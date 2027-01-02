import assert from 'node:assert/strict';
import { createECDH, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import test, { type TestContext } from 'node:test';
import { WebSocketServer, type RawData, type WebSocket } from 'ws';
import {
  acceptHostHello,
  createIdentity,
  createTotpSecret,
  fingerprint,
  isRecord,
  publicKey,
  readPairingLink,
  SendBudget,
  signIdentity,
  totpCode,
  Tunnel,
  type Identity,
  type SecureChannel,
  type TunnelFrame,
} from '../../../packages/remote/src/index.js';
import { remoteMessage, type RemoteMessage } from '../../../packages/remote/src/application.js';
import { createRemoteHost } from './host.js';
import { createPushIdentity } from './push.js';
import { loadHostState, privateKeySchema } from './hostState.js';

const UNLIMITED = { bytesPerSecond: Number.MAX_SAFE_INTEGER, framesPerSecond: 1_000_000 };

/** An in-process relay whose browsers can hold acknowledgements or send auth bursts. */
async function relayWithBrowser(laptopKey: JsonWebKey, browser: Identity, autoAuth = true) {
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address !== null && typeof address === 'object');
  const relayed: string[] = [];
  const waiters: { until: () => boolean; resolve: () => void }[] = [];
  const settle = () => {
    for (const waiter of waiters.splice(0)) {
      if (waiter.until()) waiter.resolve();
      else waiters.push(waiter);
    }
  };
  const until = (condition: () => boolean): Promise<void> =>
    new Promise((resolve) => {
      waiters.push({ until: condition, resolve });
      settle();
    });
  let laptop: WebSocket | undefined;
  const peers = new Map<string, ReturnType<typeof addBrowser>>();
  function addBrowser(id: string, identity: Identity, authenticate = true) {
    const received: RemoteMessage['type'][] = [];
    const messages: RemoteMessage[] = [];
    let acknowledging = true;
    let unsentAck: TunnelFrame | undefined;
    let channel: SecureChannel | undefined;
    let tunnel: Tunnel | undefined;
    let queue = Promise.resolve();
    let chunksSent = 0;
    let acked = 0;
    const toLaptop = (payload: unknown) => {
      assert.ok(laptop);
      laptop.send(JSON.stringify({ type: 'forward', peerId: id, payload }));
    };

    async function deliver(payload: unknown): Promise<void> {
      if (channel && tunnel) {
        const frame = await channel.decrypt(payload);
        if (isRecord(frame) && frame.type === 'ack' && typeof frame.seq === 'number')
          acked = frame.seq;
        await tunnel.receive(frame);
        settle();
        return;
      }
      const accepted = await acceptHostHello('anas', await fingerprint(laptopKey), payload);
      const secure = accepted.channel;
      channel = secure;
      toLaptop(accepted.clientHello);
      tunnel = new Tunnel({
        write: async (frame) => {
          if (frame.type === 'chunk') chunksSent++;
          if (frame.type === 'ack' && !acknowledging) unsentAck = frame;
          else toLaptop(await secure.encrypt(frame));
        },
        deliver: (value) => {
          const message = remoteMessage(value);
          messages.push(message);
          received.push(message.type);
          settle();
        },
        fail: (error) => {
          throw error;
        },
        budget: new SendBudget(UNLIMITED),
        maxReceiveChars: 1024 * 1024,
      });
      if (authenticate) void auth();
      settle();
    }
    async function auth(count = 1, code?: string, invite?: string) {
      await until(() => channel !== undefined);
      assert.ok(channel && tunnel);
      const request = {
        type: 'auth',
        publicKey: identity.publicKey,
        signature: await signIdentity(identity.privateKey, channel.challenge),
        deviceName: 'Phone',
        ...(code ? { code } : {}),
        ...(invite ? { invite } : {}),
      };
      for (let index = 0; index < count; index++) tunnel.send(request);
      await tunnel.flush();
      await until(() => acked >= chunksSent || peer.disconnected);
    }
    const peer = {
      received,
      messages,
      disconnected: false,
      auth,
      deliver(payload: unknown) {
        queue = queue.then(() => deliver(payload));
      },
      send(request: unknown) {
        assert.ok(tunnel);
        tunnel.send(request);
      },
      stopAcknowledging() {
        acknowledging = false;
      },
      async acknowledge() {
        acknowledging = true;
        assert.ok(channel && unsentAck);
        toLaptop(await channel.encrypt(unsentAck));
      },
      close() {
        assert.ok(laptop);
        laptop.send(JSON.stringify({ type: 'peer-close', peerId: id }));
      },
    };
    peers.set(id, peer);
    laptop?.send(JSON.stringify({ type: 'peer-open', peerId: id }));
    return peer;
  }
  const first = addBrowser('phone', browser, autoAuth);

  server.on('connection', (socket) => {
    laptop = socket;
    socket.send(JSON.stringify({ type: 'relay-ready', challenge: 'challenge' }));
    socket.on('message', (raw: RawData) => {
      const message: unknown = JSON.parse(String(raw));
      assert.ok(isRecord(message) && typeof message.type === 'string');
      relayed.push(message.type);
      if (message.type === 'host-auth') {
        socket.send(JSON.stringify({ type: 'host-ready' }));
        for (const peerId of peers.keys())
          socket.send(JSON.stringify({ type: 'peer-open', peerId }));
      }
      if (message.type === 'forward') {
        assert.equal(typeof message.peerId, 'string');
        peers.get(String(message.peerId))?.deliver(message.payload);
      }
      if (message.type === 'disconnect-peer') {
        const peer = peers.get(String(message.peerId));
        if (peer) peer.disconnected = true;
      }
      settle();
    });
  });

  return {
    ...first,
    url: `ws://127.0.0.1:${String(address.port)}`,
    relayed,
    addBrowser,
    until,
    close: () => server.close(),
  };
}

test(
  'a revoked browser that stops acknowledging can no longer reach the laptop',
  { timeout: 10_000 },
  async (t) => {
    const keys = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
      'sign',
      'verify',
    ]);
    const browser = await createIdentity();
    const deviceId = await fingerprint(browser.publicKey);
    const relay = await relayWithBrowser(
      publicKey(await crypto.subtle.exportKey('jwk', keys.publicKey)),
      browser,
    );
    t.after(relay.close);
    const calls: string[] = [];
    const host = await createRemoteHost({
      load: async () =>
        JSON.stringify({
          settings: {
            profile: { displayName: 'Anas', username: 'anas' },
            enabled: true,
            relayUrl: relay.url,
            clientUrl: 'http://127.0.0.1:1',
            trustDays: 7,
            keepAwake: false,
            workspace: '',
          },
          privateKey: await crypto.subtle.exportKey('jwk', keys.privateKey),
          subscriptions: {},
          secret: createTotpSecret(),
          authenticatorReady: true,
          lastStep: -1,
          failures: 0,
          lockedUntil: 0,
          devices: [
            {
              id: deviceId,
              name: 'Phone',
              publicKey: browser.publicKey,
              expiresAt: Date.now() + 60_000,
              lastSeenAt: 0,
            },
          ],
        }),
      save: async () => undefined,
      bridgeInfo: async () => ({ port: 1, token: 'unused' }),
      desktop: {
        open: () => undefined,
        close: () => undefined,
        call: (_peerId, method) => {
          calls.push(method);
        },
        listen: () => () => undefined,
        openTerminal: () => ({ post: () => undefined, close: () => undefined }),
      },
      changed: () => undefined,
      keepAwake: () => undefined,
      defaults: { relayUrl: '', clientUrl: '' },
    });
    t.after(() => host.close());
    host.resume();
    await relay.until(() => relay.received.includes('authorized'));

    // Four unacknowledged pongs fill the laptop's send window. Authorize now
    // also sends a state snapshot, so first wait for it and finish one ping
    // round trip: the socket is ordered, so once that pong is sent the laptop
    // has processed every acknowledgement the browser wrote before the ping
    // and the window is empty again.
    await relay.until(() => relay.received.includes('event'));
    relay.send({ type: 'ping' });
    await relay.until(() => relay.received.includes('pong'));
    relay.stopAcknowledging();
    const ackedPongs = relay.received.filter((type) => type === 'pong').length;
    for (let pongs = ackedPongs + 1; pongs <= ackedPongs + 4; pongs++) {
      relay.send({ type: 'ping' });
      await relay.until(() => relay.received.filter((type) => type === 'pong').length === pongs);
    }
    const forwarded = () => relay.relayed.filter((type) => type === 'forward').length;
    const beforeCall = forwarded();
    await host.revoke(deviceId);
    relay.send({ type: 'call', id: 1, method: 'appVersion', args: [] });
    // The laptop acknowledges the call once it has dispatched it.
    await relay.until(() => forwarded() === beforeCall + 1);
    assert.deepEqual(calls, []);

    // Once the browser catches up it learns why, and only then is it disconnected.
    await relay.acknowledge();
    await relay.until(() => relay.received.includes('removed'));
    await relay.until(() => relay.relayed.includes('disconnect-peer'));
  },
);

test(
  'auth floods are bounded across peers and disconnected peers skip verification',
  { timeout: 10_000 },
  async (t) => {
    const keys = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
      'sign',
      'verify',
    ]);
    const browser = await createIdentity();
    const trusted = await createIdentity();
    const relay = await relayWithBrowser(
      publicKey(await crypto.subtle.exportKey('jwk', keys.publicKey)),
      browser,
      false,
    );
    t.after(relay.close);
    const state = await loadHostState(async () => null, {
      relayUrl: relay.url,
      clientUrl: 'https://client.test',
    });
    state.settings.profile.username = 'anas';
    state.settings.enabled = true;
    state.privateKey = await crypto.subtle.exportKey('jwk', keys.privateKey);
    state.devices.push({
      id: await fingerprint(trusted.publicKey),
      name: 'Trusted',
      publicKey: trusted.publicKey,
      expiresAt: Date.now() + 60_000,
      lastSeenAt: 0,
    });
    let releaseSave = () => {};
    const saveGate = new Promise<void>((resolve) => {
      releaseSave = resolve;
    });
    let saveStarted = () => {};
    const saving = new Promise<void>((resolve) => {
      saveStarted = resolve;
    });
    t.after(releaseSave);
    let saves = 0;
    const verified: string[] = [];
    const verify = crypto.subtle.verify.bind(crypto.subtle);
    t.mock.method(crypto.subtle, 'verify', (...args: Parameters<typeof crypto.subtle.verify>) => {
      const proof = new TextDecoder().decode(args[3]);
      if (proof.startsWith('droidex-remote:device:')) verified.push(proof);
      return verify(...args);
    });
    const host = await createRemoteHost({
      load: async () => JSON.stringify(state),
      save: async () => {
        saves++;
        saveStarted();
        await saveGate;
      },
      bridgeInfo: async () => ({ port: 1, token: 'unused' }),
      desktop: {
        open() {},
        close() {},
        call() {},
        listen: () => () => {},
        openTerminal: () => ({ post() {}, close() {} }),
      },
      changed() {},
      keepAwake() {},
      defaults: { relayUrl: '', clientUrl: '' },
    });
    t.after(() => host.close());
    host.resume();
    await relay.auth(1_000);
    await saving;
    assert.equal(saves, 1);
    const queued = [];
    for (let index = 0; index < 8; index++) {
      const peer = relay.addBrowser(`queued-${String(index)}`, browser, false);
      await peer.auth();
      queued.push(peer);
    }
    assert.equal(queued[7].disconnected, true);
    assert.equal(verified.length, 1);
    queued[0].close();
    // A relay receipt from this peer orders its close before releasing the auth queue.
    await relay.auth(1);
    releaseSave();
    await Promise.all(
      queued.slice(1, 7).map((peer) => relay.until(() => peer.received.includes('locked'))),
    );
    const owner = relay.addBrowser('trusted', trusted);
    await relay.until(() => owner.received.includes('authorized'));
    assert.equal(verified.length, 8);
    assert.equal(new Set(verified).size, 8);
  },
);

/** A running host whose relay's first browser is a device the laptop remembers. */
async function hostWithRememberedBrowser(
  t: TestContext,
  options?: {
    subscribable?: boolean;
    trustDays?: 0 | 1 | 7 | 30;
    /** False leaves the authenticator unconfirmed, and turns Remote on from there. */
    authenticatorReady?: boolean;
    save?: (value: string) => Promise<void>;
  },
) {
  const keys = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
    'sign',
    'verify',
  ]);
  const remembered = await createIdentity();
  const relay = await relayWithBrowser(
    publicKey(await crypto.subtle.exportKey('jwk', keys.publicKey)),
    remembered,
  );
  t.after(relay.close);
  const secret = createTotpSecret();
  const state = await loadHostState(async () => null, {
    relayUrl: relay.url,
    clientUrl: 'https://client.test',
  });
  state.settings.profile.username = 'anas';
  state.settings.trustDays = options?.trustDays ?? 0;
  state.usernameClaimed = true;
  state.privateKey = await crypto.subtle.exportKey('jwk', keys.privateKey);
  state.secret = secret;
  state.authenticatorReady = options?.authenticatorReady ?? true;
  state.settings.enabled = state.authenticatorReady;
  const deviceId = await fingerprint(remembered.publicKey);
  state.devices.push({
    id: deviceId,
    name: 'Phone',
    publicKey: remembered.publicKey,
    expiresAt: Date.now() + 86_400_000,
    lastSeenAt: 0,
  });
  if (options?.subscribable) {
    const receiver = createECDH('prime256v1');
    const point = receiver.generateKeys();
    const identity = await createPushIdentity();
    state.pushIdentity = {
      publicKey: identity.publicKey,
      privateKey: privateKeySchema.parse(identity.privateKey),
    };
    state.subscriptions[deviceId] = {
      endpoint: 'https://fcm.googleapis.com/fcm/send/test-subscription',
      keys: { p256dh: point.toString('base64url'), auth: randomBytes(16).toString('base64url') },
    };
  }
  const host = await createRemoteHost({
    load: async () => JSON.stringify(state),
    save: options?.save ?? (async () => undefined),
    bridgeInfo: async () => ({ port: 1, token: 'unused' }),
    desktop: {
      open() {},
      close() {},
      call() {},
      listen: () => () => {},
      openTerminal: () => ({ post() {}, close() {} }),
    },
    changed() {},
    keepAwake() {},
    defaults: { relayUrl: '', clientUrl: '' },
  });
  t.after(() => host.close());
  if (state.settings.enabled) host.resume();
  else await host.configure({ enabled: true });
  await relay.until(() => relay.received.includes('authorized'));
  let nextCallId = 1;
  type Browser = Pick<typeof relay, 'messages' | 'send'>;
  async function call(browser: Browser, method: string, args: unknown[] = []) {
    const id = nextCallId++;
    browser.send({ type: 'call', id, method, args });
    let result: RemoteMessage | undefined;
    await relay.until(() => {
      result = browser.messages.find((message) => message.type === 'result' && message.id === id);
      return result !== undefined;
    });
    assert.ok(result?.type === 'result');
    return result;
  }
  // Frozen time keeps each pairing on its own authenticator step.
  const step = Math.floor(Date.now() / 30_000);
  let nextStep = step - 1;
  async function pair(peerId: string) {
    const identity = await createIdentity();
    const browser = relay.addBrowser(peerId, identity, false);
    const before = host.snapshot().pending.length;
    await browser.auth(1, await totpCode(secret, nextStep++));
    await relay.until(() => browser.received.includes('pairing'));
    const request = host.snapshot().pending.at(before);
    assert.ok(request);
    return { browser, identity, requestId: request.id };
  }
  return { host, relay, call, pair };
}

test(
  'only a remembered browser can decide a waiting device, never the waiting one itself',
  { timeout: 10_000 },
  async (t) => {
    t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
    const { host, relay, call, pair } = await hostWithRememberedBrowser(t);

    // Ask every time: approved for this connection only, so the laptop does not remember it.
    const ephemeral = await pair('ephemeral');
    await host.decide(ephemeral.requestId, true);
    await relay.until(() => ephemeral.browser.received.includes('authorized'));

    const newcomer = await pair('newcomer');
    const ephemeralView = await call(ephemeral.browser, 'getRemoteState');
    assert.ok(ephemeralView.ok && isRecord(ephemeralView.value));
    assert.deepEqual(ephemeralView.value.pending, []);
    // Devices and the pairing link stay on the laptop, even for a remembered browser.
    const rememberedView = await call(relay, 'getRemoteState');
    assert.ok(rememberedView.ok && isRecord(rememberedView.value));
    assert.ok(Array.isArray(rememberedView.value.pending));
    assert.equal(rememberedView.value.pending.length, 1);
    for (const view of [ephemeralView.value, rememberedView.value]) {
      assert.deepEqual(view.devices, []);
      assert.deepEqual(view.temporaryDevices, []);
      assert.equal(view.pairingUrl, undefined);
    }
    const refused = await call(ephemeral.browser, 'decideRemoteRequest', [
      newcomer.requestId,
      true,
    ]);
    assert.ok(!refused.ok);
    assert.equal(refused.error, 'Approve new devices from a trusted device or your laptop.');
    assert.equal(host.snapshot().pending.length, 1);

    const approved = await call(relay, 'decideRemoteRequest', [newcomer.requestId, true]);
    assert.ok(approved.ok);
    await relay.until(() => newcomer.browser.received.includes('authorized'));

    // Until it is approved, a browser that asks for anything but auth is cut off.
    const waiting = await pair('waiting');
    waiting.browser.send({
      type: 'call',
      id: 1,
      method: 'decideRemoteRequest',
      args: [waiting.requestId, true],
    });
    await relay.until(() => waiting.browser.disconnected);
    assert.equal(waiting.browser.received.includes('authorized'), false);
    assert.deepEqual(host.snapshot().pending, []);
  },
);

test(
  'a failed write applies nothing, so the approval can be retried',
  { timeout: 10_000 },
  async (t) => {
    t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
    let failWrites = false;
    const { host, relay, pair } = await hostWithRememberedBrowser(t, {
      trustDays: 7,
      save: async () => {
        if (failWrites) throw new Error('disk full');
      },
    });
    const newcomer = await pair('newcomer');
    const devicesBefore = host.snapshot().devices.length;
    failWrites = true;
    await assert.rejects(host.decide(newcomer.requestId, true), /disk full/);
    // Nothing committed in memory: the device is not trusted, the request
    // still waits and the browser is not authorized, so the owner can approve
    // it once writing works again.
    assert.equal(host.snapshot().devices.length, devicesBefore);
    assert.equal(host.snapshot().pending.length, 1);
    assert.equal(newcomer.browser.received.includes('authorized'), false);
    failWrites = false;
    await host.decide(newcomer.requestId, true);
    await relay.until(() => newcomer.browser.received.includes('authorized'));
    assert.equal(host.snapshot().devices.length, devicesBefore + 1);
  },
);

test(
  'a persist queued behind an approval write saves the devices the approval added',
  { timeout: 10_000 },
  async (t) => {
    t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
    let releaseSave = () => {};
    const saveGate = new Promise<void>((resolve) => {
      releaseSave = resolve;
    });
    t.after(releaseSave);
    let holdWrites = false;
    const saved: string[] = [];
    const { host, relay, pair } = await hostWithRememberedBrowser(t, {
      trustDays: 7,
      save: async (value: string) => {
        if (holdWrites) await saveGate;
        saved.push(value);
      },
    });
    const newcomer = await pair('newcomer');
    const newcomerId = await fingerprint(newcomer.identity.publicKey);

    // The approval write is in flight and held; the subscription's persist
    // queues behind it on the write chain and must serialize when it starts,
    // not when it was called.
    holdWrites = true;
    const approval = host.decide(newcomer.requestId, true);
    for (let round = 0; round < 10; round++) await new Promise((r) => setImmediate(r));
    const receiver = createECDH('prime256v1');
    const point = receiver.generateKeys();
    relay.send({
      type: 'push.subscribe',
      id: 99,
      subscription: {
        endpoint: 'https://fcm.googleapis.com/fcm/send/test-subscription',
        keys: { p256dh: point.toString('base64url'), auth: randomBytes(16).toString('base64url') },
      },
    });
    for (let round = 0; round < 10; round++) await new Promise((r) => setImmediate(r));
    releaseSave();
    await approval;
    await relay.until(() => newcomer.browser.received.includes('authorized'));
    await relay.until(() =>
      relay.messages.some((message) => message.type === 'result' && message.id === 99),
    );

    assert.ok(saved.length >= 2);
    const last = JSON.parse(saved.at(-1) ?? '{}') as { devices: { id: string }[] };
    assert.ok(
      last.devices.some((device) => device.id === newcomerId),
      'the last snapshot on disk carries the approved device',
    );
  },
);

test(
  'a remembered browser opens the session a delivered push pointed at, once',
  { timeout: 10_000 },
  async (t) => {
    t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
    t.mock.method(globalThis, 'fetch', () => Promise.resolve(new Response(null, { status: 201 })));
    const { host, relay, call } = await hostWithRememberedBrowser(t, { subscribable: true });
    const read = async () => {
      const result = await call(relay, 'readPendingNotificationSession');
      assert.ok(result.ok);
      return result.value;
    };
    const settle = async () => {
      for (let round = 0; round < 20; round++) await new Promise((r) => setImmediate(r));
    };

    assert.equal(await read(), null);
    host.notifyDevices('session-1');
    await settle();
    assert.deepEqual(await read(), { appSessionId: 'session-1' });
    // An activation naming another session does not consume the target.
    await call(relay, 'ackNotificationActivate', ['session-2']);
    assert.deepEqual(await read(), { appSessionId: 'session-1' });

    // Within the throttle window no push goes out, so nothing can be clicked
    // and the live target must survive rather than point nowhere.
    host.notifyDevices('session-2');
    await settle();
    assert.deepEqual(await read(), { appSessionId: 'session-1' });

    // The activation that matches consumes it: the deep link opens once.
    await call(relay, 'ackNotificationActivate', ['session-1']);
    assert.equal(await read(), null);

    // Past the throttle window a fresh notification is delivered again and
    // repoints the target.
    t.mock.timers.setTime(Date.now() + 31_000);
    host.notifyDevices('session-2');
    await settle();
    assert.deepEqual(await read(), { appSessionId: 'session-2' });

    // The target expires with the notification's relevance.
    t.mock.timers.setTime(Date.now() + 10 * 60_000);
    assert.equal(await read(), null);
  },
);

for (const trustDays of [0, 7] as const)
  test(
    `a browser that leaves to read its code comes back without another one, trusted ${String(trustDays)} days`,
    { timeout: 10_000 },
    async (t) => {
      t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
      const { host, relay, pair } = await hostWithRememberedBrowser(t, { trustDays });
      const { browser, identity, requestId } = await pair('leaves');
      browser.close();

      const waiting = relay.addBrowser('waits', identity);
      await relay.until(() => waiting.received.includes('pairing'));
      assert.deepEqual(
        host.snapshot().pending.map(({ id }) => id),
        [requestId],
      );
      waiting.close();
      await relay.auth();
      await host.decide(requestId, true);

      const approved = relay.addBrowser('returns', identity);
      await relay.until(() => approved.received.includes('authorized'));
      approved.close();
      const slept = relay.addBrowser('slept', identity);
      await relay.until(() => slept.received.includes('authorized'));

      await host.revoke(await fingerprint(identity.publicKey));
      await relay.until(() => slept.received.includes('removed'));
      slept.close();
      const removed = relay.addBrowser('removed', identity);
      await relay.until(() => removed.received.includes('locked'));
    },
  );

test(
  'an invite lets one browser ask without a code, until it is used or runs out',
  { timeout: 10_000 },
  async (t) => {
    t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
    const { host, relay } = await hostWithRememberedBrowser(t);
    const scan = async (peerId: string, { url }: { url: string }) => {
      const browser = relay.addBrowser(peerId, await createIdentity(), false);
      await browser.auth(1, undefined, readPairingLink(url)?.invite);
      await relay.until(() => browser.received.length > 0);
      return browser;
    };

    const invite = host.createInvite();
    assert.deepEqual(host.createInvite(), invite);
    const invited = await scan('invited', invite);
    assert.deepEqual((await scan('second', invite)).received, ['locked']);

    // It only asks: the laptop still has to allow it.
    assert.deepEqual(invited.received, ['pairing']);
    const [request, ...others] = host.snapshot().pending;
    assert.equal(others.length, 0);
    await host.decide(request.id, true);
    await relay.until(() => invited.received.includes('authorized'));

    const late = host.createInvite();
    assert.notEqual(late.url, invite.url);
    t.mock.timers.setTime(late.expiresAt);
    assert.deepEqual((await scan('late', late)).received, ['locked']);
    assert.notEqual(host.createInvite().url, late.url);
  },
);

test(
  'a laptop without an authenticator lets browsers in by invite only, until it has one',
  { timeout: 10_000 },
  async (t) => {
    t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
    let saved = '';
    const { host, relay } = await hostWithRememberedBrowser(t, {
      authenticatorReady: false,
      trustDays: 7,
      save: async (value) => {
        saved = value;
      },
    });
    const ask = async (peerId: string, code?: string, invite?: string) => {
      const browser = relay.addBrowser(peerId, await createIdentity(), false);
      await browser.auth(1, code, invite);
      await relay.until(() => browser.messages.length > 0);
      return browser;
    };
    const step = Math.floor(Date.now() / 30_000);
    const { secret } = await host.setup();

    const refused = await ask('refused', await totpCode(secret, step));
    assert.deepEqual(refused.messages, [{ type: 'locked', takesCodes: false }]);
    const invited = await ask(
      'invited',
      undefined,
      readPairingLink(host.createInvite().url)?.invite,
    );
    await host.decide(host.snapshot().pending[0].id, true);
    await relay.until(() => invited.received.includes('authorized'));
    const authorized = invited.messages.find((message) => message.type === 'authorized');
    assert.ok(authorized?.pushPublicKey);

    const reloaded = await loadHostState(async () => saved, { relayUrl: '', clientUrl: '' });
    assert.equal(reloaded.authenticatorReady, false);
    assert.equal(reloaded.devices.length, 2);

    await host.confirm(await totpCode(secret, step));
    assert.deepEqual((await ask('coded', await totpCode(secret, step + 1))).received, ['pairing']);
    assert.ok(!relay.relayed.includes('disconnect-peer'));
  },
);

test('a declined browser needs a new code', { timeout: 10_000 }, async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const { host, relay, pair } = await hostWithRememberedBrowser(t);
  const { browser, identity, requestId } = await pair('declined');
  await host.decide(requestId, false);
  await relay.until(() => browser.received.includes('denied'));
  browser.close();
  const again = relay.addBrowser('again', identity);
  await relay.until(() => again.received.includes('locked'));
});

test(
  'a trusted browser edits the profile but never the username',
  { timeout: 10_000 },
  async (t) => {
    const { host, relay, call } = await hostWithRememberedBrowser(t);
    const photo = 'data:image/webp;base64,UklGRg==';
    const edited = await call(relay, 'editProfile', [
      { displayName: 'Anas', username: 'someone-else', photo },
    ]);
    assert.equal(edited.ok, true);
    assert.deepEqual(host.snapshot().profile, { displayName: 'Anas', username: 'anas', photo });
    const link = { displayName: 'Anas', photo: 'https://example.com/me.png' };
    assert.equal((await call(relay, 'editProfile', [link])).ok, false);
  },
);
