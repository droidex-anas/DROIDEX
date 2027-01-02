import {
  authenticateDevice,
  identityKey,
  renewTrust,
  setupAuthenticator,
  type Invite,
} from './authentication.js';
import {
  settingsSchema,
  importIdentity,
  privateKeySchema,
  validateUrls,
  loadHostState,
  serializeHostState,
} from './hostState.js';
import { claimHandle, RelayConnection } from './relayConnection.js';
import {
  createHostHello,
  fingerprint,
  finishHostHello,
  HOST_SEND_LIMITS,
  isRecord,
  MAX_WAITING_FRAMES,
  pairingLink,
  randomNonce,
  SendBudget,
  Tunnel,
  verifyTotp,
  type HostHandshake,
  type Identity,
  type SecureChannel,
} from '../../../packages/remote/src/index.js';
import {
  isRemoteHostMethod,
  REMOTE_PROTOCOL_VERSION,
  remoteRequest,
  type RemoteHostMethod,
  type RemoteMessage,
  type RemoteRequest,
} from '../../../packages/remote/src/application.js';
import type {
  RemoteDevice,
  RemoteInvite,
  RemotePending,
  RemoteSettings,
  RemoteState,
} from '../../../packages/remote/src/desktop.js';
import { createPushIdentity, createPushNotifications, validatePushSubscription } from './push.js';
import { publishProfile, readPublishedProfile, revokeProfile } from './profilePublication.js';
import { PeerSession, type PeerSessionRequest, type RemoteDesktop } from './peerSession.js';

interface Peer {
  id: string;
  handshake: HostHandshake;
  channel?: SecureChannel;
  tunnel?: Tunnel;
  session?: PeerSession;
  device?: RemoteDevice;
  // Set once the laptop has cut this browser off; it is only told why.
  dismissed: boolean;
  deadline: number;
  heardAt: number;
  queued: number;
  queue: Promise<void>;
  lastBrowserState?: string;
}
interface Pending {
  view: RemotePending;
  /** Null while the browser is away: its owner may be reading the code in another app. */
  peer: Peer | null;
  device: RemoteDevice;
  rememberDevice: boolean;
}

// A pasted image travels as a data URL inside one desktop call.
const MAX_BROWSER_PACKET_CHARS = 32 * 1024 * 1024;
const MAX_AUTHORIZED_PEERS = 8;
const MAX_PENDING_AUTHS = 8;
// Anyone can open a socket, so browsers not yet authorized share a small pool
// where a newcomer evicts the oldest instead of locking the owner out.
const MAX_WAITING_PEERS = 16;
const DISMISS_FLUSH_MS = 2_000;
// Longer than one relay socket lives unapproved, so the browser may come and go.
const APPROVAL_MS = 10 * 60_000;
const INVITE_MS = 10 * 60_000;
// A phone that sleeps loses its socket. One approved for this connection only
// may pick it up again within this long.
const RETURN_MS = 5 * 60_000;
// Browsers ping every 30 seconds, once a minute from a background tab.
const PEER_SILENCE_MS = 150_000;
// A phone may take a while to unlock and open the notification.
const ATTENTION_MS = 10 * 60_000;

export async function createRemoteHost(options: {
  load: () => Promise<string | null>;
  save: (value: string) => Promise<void>;
  bridgeInfo: () => Promise<{ port: number; token: string }>;
  desktop: RemoteDesktop;
  changed: (state: RemoteState) => void;
  keepAwake: (enabled: boolean) => void;
  defaults: { relayUrl: string; clientUrl: string };
}) {
  const state = await loadHostState(options.load, options.defaults);
  let identity: Identity | null = state.privateKey ? await importIdentity(state.privateKey) : null;
  let pin = identity ? await fingerprint(identity.publicKey) : '';
  let status: RemoteState['status'] = 'off';
  let error: string | undefined;
  let mutations = Promise.resolve();
  let authQueue = Promise.resolve();
  const authenticating = new Set<Peer>();
  const peers = new Map<string, Peer>();
  const pending = new Map<string, Pending>();
  const away = new Map<string, { device: RemoteDevice; until: number }>();
  let invite: Invite | null = null;
  // The session the laptop's latest notification was about. Push only reaches
  // remembered devices, so only they read it and follow it to that session.
  let attention: { appSessionId: string; expiresAt: number } | null = null;
  // Push delivery resolves whenever the service answers, so a late resolution
  // must not overwrite the target of a newer, already-applied notification.
  let attentionSeq = 0;
  let attentionAppliedSeq = 0;
  // One relay socket carries every browser, so they share its send rate.
  const budget = new SendBudget(HOST_SEND_LIMITS);
  const relay = new RelayConnection(
    () => {
      if (!identity) throw new Error('Claim your username first');
      return { origin: state.settings.relayUrl, handle: state.settings.profile.username, identity };
    },
    {
      status: (next, message) => {
        status = next;
        error = message;
        changed();
      },
      open: async (id, isCurrent) => {
        if (!identity) {
          relay.send({ type: 'disconnect-peer', peerId: id });
          return;
        }
        const waiting = [...peers.values()].filter((peer) => !peer.device && !isPending(peer));
        if (waiting[0] && waiting.length >= MAX_WAITING_PEERS) drop(waiting[0]);
        const handshake = await createHostHello(state.settings.profile.username, identity);
        if (!state.settings.enabled || !isCurrent()) return;
        const peer: Peer = {
          id,
          handshake,
          dismissed: false,
          deadline: Date.now() + 120_000,
          heardAt: Date.now(),
          queue: Promise.resolve(),
          queued: 0,
        };
        peers.set(id, peer);
        forward(peer, handshake.hello);
      },
      payload: (id, value) => {
        const peer = peers.get(id);
        if (!peer) return;
        peer.heardAt = Date.now();
        if (++peer.queued > MAX_WAITING_FRAMES) {
          drop(peer);
          return;
        }
        peer.queue = peer.queue
          .then(() => receive(peer, value))
          .catch(() => {
            drop(peer);
          })
          .finally(() => {
            peer.queued--;
          });
      },
      close: (id) => {
        const peer = peers.get(id);
        if (!peer) return;
        detach(peer);
        changed();
      },
      disconnected: () => {
        for (const peer of [...peers.values()]) detach(peer);
      },
    },
  );
  const push = createPushNotifications(
    () => state,
    persist,
    (message) => {
      error = message;
      changed();
    },
  );
  function snapshot(): RemoteState {
    const url = pairingUrl();
    return {
      ...state.settings,
      status,
      ...(error ? { error } : {}),
      devices: state.devices.filter((device) => device.expiresAt > Date.now()),
      temporaryDevices: temporaryDevices(),
      pending: [...pending.values()].map((item) => item.view),
      usernameClaimed: state.usernameClaimed,
      authenticatorReady: state.authenticatorReady,
      ...(url ? { pairingUrl: url } : {}),
    };
  }
  function pairingUrl(secret?: string): string | null {
    const { clientUrl, profile } = state.settings;
    if (!pin || !profile.username) return null;
    return pairingLink(clientUrl.replace(/\/$/, ''), profile.username, pin, secret);
  }
  function createInvite(): RemoteInvite {
    // One that still works is shared, so a second dialog does not end the first one's QR code.
    const live =
      invite && invite.expiresAt > Date.now()
        ? invite
        : { secret: randomNonce(), expiresAt: Date.now() + INVITE_MS };
    const url = pairingUrl(live.secret);
    if (!state.settings.enabled || !url) throw new Error('Turn on Remote first');
    invite = live;
    return { url, expiresAt: live.expiresAt };
  }
  function temporaryDevices(): RemoteDevice[] {
    const connected = new Map<string, RemoteDevice>();
    for (const { device, dismissed } of peers.values())
      if (device && !dismissed && !state.devices.some((item) => item.id === device.id))
        connected.set(device.id, device);
    for (const [id, { device, until }] of away) if (until > Date.now()) connected.set(id, device);
    return [...connected.values()];
  }
  // A browser only renders the approval card, so it gets the requests it may
  // decide (none unless the laptop remembers it) and nothing else: devices,
  // the pairing link and laptop settings stay on the laptop. A waiting browser
  // never sees its own request; until approved it may only authenticate.
  function browserState(peer: Peer): RemoteState {
    const { profile, enabled, relayUrl, clientUrl, trustDays } = state.settings;
    return {
      profile,
      enabled,
      relayUrl,
      clientUrl,
      trustDays,
      keepAwake: false,
      workspace: '',
      status,
      devices: [],
      temporaryDevices: [],
      pending: remembered(peer) ? [...pending.values()].map((item) => item.view) : [],
      usernameClaimed: state.usernameClaimed,
      authenticatorReady: state.authenticatorReady,
    };
  }
  function remembered(peer: Peer): boolean {
    const id = peer.device?.id;
    return state.devices.some((device) => device.id === id && device.expiresAt > Date.now());
  }
  function sendBrowserState(peer: Peer): void {
    const next = browserState(peer);
    const serialized = JSON.stringify(next);
    if (peer.lastBrowserState === serialized) return;
    peer.lastBrowserState = serialized;
    send(peer, { type: 'event', event: 'onRemoteState', payload: next });
  }
  function changed(): void {
    options.changed(snapshot());
    for (const peer of peers.values()) if (peer.session && !peer.dismissed) sendBrowserState(peer);
  }
  // Every host-state write is a step on this chain and serializes `state` when
  // its turn comes, not when it was queued, so a persist queued behind an
  // approval write saves the devices that approval added.
  let writes: Promise<void> = Promise.resolve();
  function persist(): Promise<void> {
    const run = writes.then(() => options.save(serializeHostState(state)));
    writes = run.catch(() => undefined);
    return run;
  }
  // A published profile lives at the claimed username on its relay, so it has
  // to come down before either changes.
  async function requireUnpublished(): Promise<void> {
    if (!state.usernameClaimed || !identity) return;
    const currentUsername = state.settings.profile.username;
    if (!currentUsername || !state.settings.relayUrl) {
      throw new Error('Restore your Remote address before changing username or relay');
    }
    if (await readPublishedProfile(state.settings.relayUrl, currentUsername, identity)) {
      throw new Error('Unpublish your profile before changing username or relay');
    }
  }
  // Registers the username at the relay under the laptop's key, making the
  // key first if this is the laptop's first claim. Nothing is stored here: the
  // caller keeps the key only once the relay has accepted it.
  async function claimUsername(
    next: RemoteSettings,
  ): Promise<{ privateKey: JsonWebKey; identity: Identity }> {
    if (!next.relayUrl) throw new Error('Configure the Remote relay before claiming');
    const privateKey = await identityKey(state);
    const claimant = await importIdentity(privateKey);
    await claimHandle(next.relayUrl, next.profile.username, claimant);
    return { privateKey, identity: claimant };
  }
  function profileCredentials(): { identity: Identity; relayUrl: string; username: string } {
    const username = state.settings.profile.username;
    if (!identity || !username) {
      throw new Error('Finish Remote setup before publishing your profile');
    }
    if (!state.settings.relayUrl) throw new Error('Configure the Remote relay before publishing');
    return { identity, relayUrl: state.settings.relayUrl, username };
  }
  function active(peer: Peer): boolean {
    return state.settings.enabled && peers.get(peer.id) === peer;
  }
  function isPending(peer: Peer): boolean {
    return [...pending.values()].some((item) => item.peer === peer);
  }
  function forward(peer: Peer, payload: unknown): void {
    if (active(peer)) relay.send({ type: 'forward', peerId: peer.id, payload });
  }
  function send(peer: Peer, message: RemoteMessage): void {
    if (active(peer)) peer.tunnel?.send(message);
  }
  function release(peer: Peer): void {
    peer.session?.close();
    peer.tunnel?.close();
  }
  // A browser whose connection was lost keeps what it was granted or waits for.
  function detach(peer: Peer): void {
    release(peer);
    peers.delete(peer.id);
    for (const item of pending.values()) if (item.peer === peer) item.peer = null;
    if (peer.device && !peer.dismissed && !remembered(peer))
      away.set(peer.device.id, { device: peer.device, until: Date.now() + RETURN_MS });
  }
  function drop(peer: Peer): void {
    for (const [id, item] of pending) if (item.peer === peer) pending.delete(id);
    detach(peer);
    relay.send({ type: 'disconnect-peer', peerId: peer.id });
    changed();
  }
  const locked = (): RemoteMessage => ({ type: 'locked', takesCodes: state.authenticatorReady });
  // Cuts the browser off at once, then disconnects it once it has been told
  // why, or after a short wait if it stops acknowledging.
  async function dismiss(peer: Peer, message: RemoteMessage): Promise<void> {
    if (peer.dismissed) return;
    peer.dismissed = true;
    peer.session?.close();
    send(peer, message);
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      peer.tunnel?.flush(),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, DISMISS_FLUSH_MS);
      }),
    ]);
    clearTimeout(timer);
    if (peers.get(peer.id) === peer) drop(peer);
  }
  function stop(): void {
    relay.stop();
    pending.clear();
    away.clear();
    invite = null;
    options.keepAwake(false);
    status = 'off';
    changed();
  }
  async function receive(peer: Peer, value: unknown): Promise<void> {
    if (!active(peer)) return;
    if (!peer.channel) {
      const channel = await finishHostHello(state.settings.profile.username, peer.handshake, value);
      peer.channel = channel;
      peer.tunnel = new Tunnel({
        write: async (frame) => {
          forward(peer, await channel.encrypt(frame));
        },
        deliver: (message) => {
          dispatch(peer, remoteRequest(message));
        },
        fail: () => {
          drop(peer);
        },
        drained: () => peer.session?.resume(),
        budget,
        relayCountsFrames: relay.countsFrames,
        maxReceiveChars: MAX_BROWSER_PACKET_CHARS,
      });
      return;
    }
    const frame = await peer.channel.decrypt(value);
    if (active(peer)) await peer.tunnel?.receive(frame);
  }
  function dispatch(peer: Peer, request: RemoteRequest): void {
    if (!active(peer) || peer.dismissed) return;
    if (!peer.device) {
      queueAuthentication(peer, request);
      return;
    }
    if (peer.device.expiresAt <= Date.now()) {
      void dismiss(peer, locked());
      return;
    }
    switch (request.type) {
      case 'auth':
        return;
      case 'ping':
        send(peer, { type: 'pong' });
        return;
      case 'push.subscribe':
      case 'push.unsubscribe':
        void updatePush(peer, request);
        return;
      case 'call':
        if (isRemoteHostMethod(request.method)) {
          void answerHostCall(peer, request, request.method);
          return;
        }
        peer.session?.handle(request);
        return;
      default:
        peer.session?.handle(request satisfies PeerSessionRequest);
    }
  }
  // Until the laptop approves it, a browser may only authenticate; anything else disconnects it.
  function queueAuthentication(peer: Peer, request: RemoteRequest): void {
    if (request.type !== 'auth') throw new Error('Authenticate before sending requests');
    if (authenticating.has(peer)) return;
    if (authenticating.size >= MAX_PENDING_AUTHS) {
      drop(peer);
      return;
    }
    authenticating.add(peer);
    authQueue = authQueue
      .then(() => authenticate(peer, request))
      .catch(() => {
        drop(peer);
      })
      .finally(() => {
        authenticating.delete(peer);
      });
  }
  async function updatePush(
    peer: Peer,
    request: Extract<RemoteRequest, { type: 'push.subscribe' | 'push.unsubscribe' }>,
  ): Promise<void> {
    const deviceId = peer.device?.id;
    try {
      if (!deviceId || !remembered(peer)) throw new Error('Notifications need a trusted device');
      if (request.type === 'push.subscribe')
        state.subscriptions[deviceId] = validatePushSubscription(request.subscription);
      else Reflect.deleteProperty(state.subscriptions, deviceId);
      await persist();
      send(peer, { type: 'result', id: request.id, ok: true, value: null });
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : 'Notifications failed';
      send(peer, { type: 'result', id: request.id, ok: false, error: message });
    }
  }
  async function answerHostCall(
    peer: Peer,
    request: Extract<RemoteRequest, { type: 'call' }>,
    method: RemoteHostMethod,
  ): Promise<void> {
    try {
      const value = await hostCall(peer, method, request.args);
      send(peer, { type: 'result', id: request.id, ok: true, value });
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : 'The laptop could not do that';
      send(peer, { type: 'result', id: request.id, ok: false, error: message });
    }
  }
  async function hostCall(peer: Peer, method: RemoteHostMethod, args: unknown[]): Promise<unknown> {
    switch (method) {
      case 'getRemoteState':
        return browserState(peer);
      case 'editProfile':
        await editProfile(args[0]);
        return browserState(peer);
      case 'decideRemoteRequest':
        // Cheapest check first: a browser that is not remembered can never
        // decide, so it must not even join the shared mutation queue.
        if (!remembered(peer))
          throw new Error('Approve new devices from a trusted device or your laptop.');
        await decide(args[0], args[1], peer);
        return browserState(peer);
      case 'readPendingNotificationSession':
        if (attention && attention.expiresAt <= Date.now()) attention = null;
        return attention && remembered(peer) ? { appSessionId: attention.appSessionId } : null;
      case 'ackNotificationActivate':
        if (remembered(peer) && attention?.appSessionId === args[0]) attention = null;
        return null;
    }
  }
  // A browser may change how its owner looks, never the username, which is
  // this laptop's address.
  function editProfile(value: unknown): Promise<void> {
    return mutate(async () => {
      if (!isRecord(value)) throw new Error('Invalid profile');
      const { username } = state.settings.profile;
      const { displayName, photo } = value;
      state.settings = settingsSchema.parse({
        ...state.settings,
        profile: { username, displayName, photo },
      });
      await persist();
      changed();
    });
  }
  /** Approves or declines a waiting browser, for the laptop window or a remembered browser. */
  function decide(id: unknown, approved: unknown, decider?: Peer): Promise<RemoteState> {
    return mutate(async () => {
      if (typeof id !== 'string' || typeof approved !== 'boolean')
        throw new Error('Invalid approval');
      if (decider && (!active(decider) || decider.dismissed || !remembered(decider)))
        throw new Error('Approve new devices from a trusted device or your laptop.');
      const item = pending.get(id);
      const live = item && item.view.expiresAt > Date.now() && !item.peer?.dismissed;
      if (!live || !approved) {
        pending.delete(id);
        changed();
        if (!live) throw new Error('This request expired');
        if (item.peer) void dismiss(item.peer, { type: 'denied' });
        return snapshot();
      }
      const approvedDevice = item.device;
      const others = state.devices.filter(
        (device) => device.expiresAt > Date.now() && device.id !== approvedDevice.id,
      );
      // A refusal here leaves the request waiting, so it can be approved after a revoke.
      if (item.rememberDevice && others.length >= 20)
        throw new Error('Revoke a device before pairing another');
      // A remembered approval reaches disk before memory, as one step on the
      // write chain: a failed write applies nothing, so it can be retried.
      if (item.rememberDevice) {
        const nextDevices = [...others, approvedDevice];
        const run = writes.then(async () => {
          await options.save(serializeHostState({ ...state, devices: nextDevices }));
          state.devices = nextDevices;
        });
        writes = run.catch(() => undefined);
        await run;
      } else {
        state.devices = others;
      }
      pending.delete(id);
      if (item.peer) authorize(item.peer, approvedDevice);
      else if (!item.rememberDevice)
        away.set(approvedDevice.id, { device: approvedDevice, until: Date.now() + RETURN_MS });
      changed();
      return snapshot();
    });
  }
  async function authenticate(peer: Peer, value: unknown): Promise<void> {
    if (!active(peer) || !peer.channel || peer.device || isPending(peer)) return;
    const result = await authenticateDevice(
      state,
      peer.channel,
      value,
      () => active(peer),
      (id) => pendingFrom(id) !== undefined || (away.get(id)?.until ?? 0) > Date.now(),
      invite,
    );
    if (!active(peer)) return;
    if (result.kind === 'trusted') {
      authorize(peer, result.device);
      void persist().catch(() => undefined);
      return;
    }
    if (result.kind === 'returning') {
      comeBack(peer, result.id);
      return;
    }
    await persist();
    if (!active(peer)) return;
    if (result.kind === 'locked') {
      send(peer, locked());
      return;
    }
    if (pending.size >= 20) return;
    if (result.invited) invite = null;
    const { id, key, name } = result;
    const pendingId = crypto.randomUUID();
    const expiresAt =
      state.settings.trustDays === 0
        ? Date.now() + 12 * 60 * 60_000
        : Date.now() + state.settings.trustDays * 86_400_000;
    const proposed: RemoteDevice = {
      id,
      name,
      publicKey: key,
      expiresAt,
      lastSeenAt: Date.now(),
    };
    pending.set(pendingId, {
      view: {
        id: pendingId,
        title: `Approve ${proposed.name}?`,
        detail: `Device ${id.slice(0, 12)} · ${state.settings.trustDays === 0 ? 'this connection' : `${String(state.settings.trustDays)} days`}`,
        expiresAt: Date.now() + APPROVAL_MS,
      },
      peer,
      device: proposed,
      rememberDevice: state.settings.trustDays > 0,
    });
    changed();
    void push.notify('pairing');
    send(peer, { type: 'pairing', deviceId: id });
  }
  function pendingFrom(deviceId: string): Pending | undefined {
    return [...pending.values()].find(
      (item) => item.device.id === deviceId && item.view.expiresAt > Date.now(),
    );
  }
  function comeBack(peer: Peer, deviceId: string): void {
    const item = pendingFrom(deviceId);
    if (item) {
      const previous = item.peer;
      item.peer = peer;
      if (previous) drop(previous);
      send(peer, { type: 'pairing', deviceId });
      return;
    }
    const known = away.get(deviceId);
    away.delete(deviceId);
    if (known) authorize(peer, known.device);
    else send(peer, locked());
  }
  function authorize(peer: Peer, device: RemoteDevice): void {
    const tunnel = peer.tunnel;
    if (!tunnel || peer.session) return;
    // A phone that slept leaves its old session behind, so that one goes first.
    const authorized = [...peers.values()].filter((item) => item.device);
    if (authorized.length >= MAX_AUTHORIZED_PEERS) {
      drop(authorized.find((item) => item.device?.id === device.id) ?? authorized[0]);
    }
    peer.device = device;
    relay.send({ type: 'authorize-peer', peerId: peer.id });
    peer.session = new PeerSession({
      peerId: peer.id,
      desktop: options.desktop,
      bridgeInfo: options.bridgeInfo,
      send: (message) => {
        send(peer, message);
      },
      queuedChars: () => tunnel.queuedChars,
    });
    const remembered = state.devices.some((item) => item.id === device.id);
    send(peer, {
      type: 'authorized',
      protocol: REMOTE_PROTOCOL_VERSION,
      expiresAt: device.expiresAt,
      pushPublicKey: remembered ? (state.pushIdentity?.publicKey ?? null) : null,
    });
    // A reconnecting browser only re-reads its state on this event, so changes
    // made while it was away reach it now rather than on the next change.
    sendBrowserState(peer);
  }
  function mutate<T>(action: () => Promise<T>): Promise<T> {
    const run = mutations.then(action);
    mutations = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }
  const sweep = setInterval(() => {
    for (const [id, item] of pending)
      if (item.view.expiresAt <= Date.now()) {
        pending.delete(id);
        if (item.peer) drop(item.peer);
        else changed();
      }
    for (const [id, { until }] of away)
      if (until <= Date.now()) {
        away.delete(id);
        changed();
      }
    for (const peer of [...peers.values()]) {
      // One waiting for approval lives as long as its request, checked above.
      if (isPending(peer)) continue;
      const { device } = peer;
      if (device && remembered(peer) && device.expiresAt - Date.now() < 12 * 60 * 60_000) {
        renewTrust(state, device);
        void persist().catch(() => undefined);
      }
      const until = device
        ? Math.min(device.expiresAt, peer.heardAt + PEER_SILENCE_MS)
        : peer.deadline;
      if (until <= Date.now()) drop(peer);
    }
  }, 10_000);
  sweep.unref();

  return {
    snapshot,
    notifyDevices(appSessionId: string | null) {
      // The target belongs to the click, so it is only remembered when a push
      // service actually accepted one: a throttled or undeliverable burst must
      // not overwrite what an earlier, delivered notification still points at.
      const seq = ++attentionSeq;
      void push.notify('attention').then((sent) => {
        if (!sent || seq <= attentionAppliedSeq) return;
        attentionAppliedSeq = seq;
        // A notice about no particular chat supersedes the last one's deep link.
        attention = appSessionId ? { appSessionId, expiresAt: Date.now() + ATTENTION_MS } : null;
      });
    },
    getPublishedProfile() {
      const credentials = profileCredentials();
      return readPublishedProfile(credentials.relayUrl, credentials.username, credentials.identity);
    },
    publishPublicProfile(currentPayload: unknown, payload: unknown) {
      return mutate(async () => {
        const credentials = profileCredentials();
        return publishProfile(
          credentials.relayUrl,
          credentials.username,
          credentials.identity,
          currentPayload,
          payload,
        );
      });
    },
    revokePublicProfile(payload: unknown) {
      return mutate(async () => {
        const credentials = profileCredentials();
        await revokeProfile(
          credentials.relayUrl,
          credentials.username,
          credentials.identity,
          payload,
        );
      });
    },
    configure(patch: unknown) {
      return mutate(async () => {
        if (!isRecord(patch)) throw new Error('Invalid remote settings');
        const next = settingsSchema.parse({ ...state.settings, ...patch });
        validateUrls(next);
        const isUsernameFixed =
          state.settings.enabled || state.authenticatorReady || snapshot().devices.length > 0;
        if (isUsernameFixed && next.profile.username !== state.settings.profile.username)
          throw new Error(
            'Your paired username is fixed. Turn remote off and reset pairing before changing it',
          );
        const publicationLocationChanged =
          next.profile.username !== state.settings.profile.username ||
          next.relayUrl !== state.settings.relayUrl;
        if (publicationLocationChanged) await requireUnpublished();
        // A username is stored only once the relay gave it to this laptop's
        // key. A profile saved before claiming moved here claims on its next save.
        const claimed =
          next.profile.username !== '' &&
          (publicationLocationChanged || (!state.usernameClaimed && 'profile' in patch))
            ? await claimUsername(next)
            : null;
        // Before usernames were claimed here, setting up the authenticator claimed them.
        const isClaimed = claimed !== null || state.usernameClaimed || state.authenticatorReady;
        if (next.enabled && !(next.profile.username && isClaimed))
          throw new Error('Claim your username first');
        const reconnect =
          next.enabled !== state.settings.enabled || next.relayUrl !== state.settings.relayUrl;
        if (reconnect) stop();
        if (claimed) {
          state.privateKey = claimed.privateKey;
          state.usernameClaimed = true;
          identity = claimed.identity;
          pin = await fingerprint(identity.publicKey);
        } else if (publicationLocationChanged) state.usernameClaimed = false;
        if (next.enabled && !state.pushIdentity) {
          const { publicKey, privateKey } = await createPushIdentity();
          state.pushIdentity = { publicKey, privateKey: privateKeySchema.parse(privateKey) };
        }
        state.settings = next;
        await persist();
        if (next.enabled) {
          options.keepAwake(next.keepAwake);
          if (reconnect) relay.start();
        }
        changed();
        return snapshot();
      });
    },
    setup() {
      return mutate(async () => {
        const setup = await setupAuthenticator(state, persist);
        changed();
        return setup;
      });
    },
    confirm(code: unknown) {
      return mutate(async () => {
        const step =
          typeof code === 'string' && state.secret
            ? await verifyTotp(state.secret, code, Date.now(), state.lastStep)
            : null;
        if (step === null) throw new Error('Enter the current six-digit authenticator code');
        // The setup code must not also unlock a pairing.
        state.lastStep = step;
        state.authenticatorReady = true;
        await persist();
        changed();
        return snapshot();
      });
    },
    createInvite,
    decide(id: unknown, approved: unknown) {
      return decide(id, approved);
    },
    revoke(id: unknown) {
      return mutate(async () => {
        if (typeof id !== 'string') throw new Error('Invalid device');
        state.devices = state.devices.filter((device) => device.id !== id);
        Reflect.deleteProperty(state.subscriptions, id);
        away.delete(id);
        for (const peer of peers.values())
          if (peer.device?.id === id) void dismiss(peer, { type: 'removed' });
        await persist();
        changed();
        return snapshot();
      });
    },
    reset() {
      return mutate(async () => {
        stop();
        state.settings.enabled = false;
        state.devices = [];
        state.subscriptions = {};
        state.secret = undefined;
        state.authenticatorReady = false;
        state.lastStep = -1;
        state.failures = 0;
        state.lockedUntil = 0;
        await persist();
        return snapshot();
      });
    },
    reconnect() {
      relay.reconnect();
    },
    resume() {
      if (state.settings.enabled) {
        validateUrls(state.settings);
        options.keepAwake(state.settings.keepAwake);
        relay.start();
      }
    },
    close() {
      clearInterval(sweep);
      stop();
      return mutations;
    },
  };
}
