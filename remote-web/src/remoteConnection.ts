import {
  acceptHostHello,
  browserSendLimits,
  isRecord,
  MAX_RELAY_FRAME_BYTES,
  SendBudget,
  signIdentity,
  Tunnel,
  type SecureChannel,
} from '../../packages/remote/src/index';
import {
  REMOTE_PROTOCOL_VERSION,
  remoteMessage,
  toWire,
  type RemoteDesktopEvent,
  type RemoteDesktopMethod,
  type RemoteHostEvent,
  type RemoteHostMethod,
  type RemoteMessage,
  type RemoteRequest,
} from '../../packages/remote/src/application';
import { currentDeviceName } from './deviceName';
import { LAST_HANDLE_KEY, prepareDevice, writeDevice, type BrowserDevice } from './deviceStore';
import { RemoteBridgeSocket, RemoteTerminalChannel } from './remoteChannels';

const DEFAULT_RELAY_URL = 'wss://droidex-relay.mdanas7869292.workers.dev';
const HANDSHAKE_TIMEOUT_MS = 10_000;
const HEARTBEAT_MS = 30_000;
const MAX_UNANSWERED_PINGS = 2;
// How often a phone in use checks that its line to the relay is alive, and how
// long an answer may take behind a large frame on a slow network.
const LINE_CHECK_MS = 10_000;
const LINE_PATIENCE_MS = 8_000;
// How long a socket that slept with its phone gets to show it is still alive.
const WAKE_PATIENCE_MS = 1_000;
const RECONNECT_CAP_MS = 15_000;
// The laptop's reply to a request that reads a large file can take a while.
const CALL_TIMEOUT_MS = 120_000;
// The largest upload takes minutes on a slow network. A dead line shows sooner by itself.
const UPLOAD_TIMEOUT_MS = 10 * 60_000;
// Each new try sends the whole file again, so a link that keeps dropping has to give up.
const MAX_UPLOAD_TRIES = 5;
const MAX_LAPTOP_PACKET_CHARS = 64 * 1024 * 1024;

export type ConnectionStatus =
  | { kind: 'connecting' }
  | { kind: 'offline' }
  // Without `takesCodes` only an invite gets this browser in.
  | { kind: 'code'; feedback: string; wasTrusted: boolean; takesCodes: boolean }
  | { kind: 'pairing' }
  | { kind: 'ready'; pushPublicKey: string | null }
  | { kind: 'denied' }
  | { kind: 'removed' }
  | { kind: 'error'; message: string };

/** The link dropped before the laptop answered, so the call may be made again. */
class LinkDroppedError extends Error {}

interface PendingCall {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

interface Link {
  socket: WebSocket;
  channel: SecureChannel | null;
  tunnel: Tunnel | null;
  budget: SendBudget;
}

/**
 * One browser's encrypted link to the laptop: the relay socket, the pairing
 * handshake, and every call, bridge socket and terminal riding on it.
 * Reconnects on its own until disposed.
 */
export class RemoteConnection {
  status: ConnectionStatus = { kind: 'connecting' };
  device: BrowserDevice | null = null;
  private link: Link | null = null;
  private generation = 0;
  private attempts = 0;
  private disposed = false;
  private nextId = 1;
  private lastReceivedAt = 0;
  /** Pings to the laptop since its last frame. The relay's own answers say nothing about it. */
  private unansweredPings = 0;
  private timers: ReturnType<typeof setTimeout>[] = [];
  private heartbeat: ReturnType<typeof setInterval> | undefined;
  private lineCheck: ReturnType<typeof setInterval> | undefined;
  private lineTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly calls = new Map<number, PendingCall>();
  private readonly bridges = new Map<number, RemoteBridgeSocket>();
  /** Bridge sockets asked for while the link was down, opened the moment it is back. */
  private readonly waitingBridges = new Map<number, string>();
  private code: string | undefined;
  private codeSent = false;
  private wasTrusted = false;
  private readonly terminals = new Map<string, RemoteTerminalChannel>();
  private readonly listeners = new Map<
    RemoteDesktopEvent | RemoteHostEvent,
    Set<(payload: unknown) => void>
  >();
  private readonly statusListeners = new Set<(status: ConnectionStatus) => void>();

  constructor(
    readonly handle: string,
    readonly pin: string,
    private invite?: string,
  ) {
    window.addEventListener('online', this.resume);
    document.addEventListener('visibilitychange', this.resume);
    void this.connect();
  }

  onStatus(listener: (status: ConnectionStatus) => void): () => void {
    this.statusListeners.add(listener);
    return () => this.statusListeners.delete(listener);
  }

  retry(): void {
    this.attempts = 0;
    void this.connect();
  }

  dispose(): void {
    this.disposed = true;
    window.removeEventListener('online', this.resume);
    document.removeEventListener('visibilitychange', this.resume);
    this.disconnect('This browser was signed out.');
  }

  /** Submits a fresh code, or holds it for the moment a link that dropped is back. */
  async authenticate(code: string): Promise<void> {
    this.code = code;
    this.setStatus({ kind: 'pairing' });
    if (this.link?.tunnel) await this.introduce(this.link);
    else if (!this.link) this.retry();
  }

  // Always asked without a code first: the laptop may trust this browser, or
  // still hold the code it passed before its phone went to sleep. An invite goes
  // along, since the laptop only uses it up for a browser it does not know.
  private async introduce(link: Link): Promise<void> {
    if (!link.channel || !link.tunnel || !this.device) return;
    const { code, device, invite } = this;
    this.code = undefined;
    this.codeSent = code !== undefined;
    const [signature, deviceName] = await Promise.all([
      signIdentity(device.identity.privateKey, link.channel.challenge),
      currentDeviceName(),
    ]);
    link.tunnel.send({
      type: 'auth',
      publicKey: device.identity.publicKey,
      signature,
      deviceName,
      ...(code ? { code } : {}),
      ...(invite ? { invite } : {}),
    } satisfies RemoteRequest);
  }

  call(method: RemoteDesktopMethod | RemoteHostMethod, args: unknown[]): Promise<unknown> {
    return this.request((id) => ({ type: 'call', id, method, args: toWire(args) as unknown[] }));
  }

  /** Saves a file on the laptop, starting again when the link drops: saving twice does no harm. */
  async upload(method: 'saveImage' | 'saveAttachment', args: string[]): Promise<string> {
    for (let tries = 1; ; tries++) {
      await this.ready();
      try {
        const path = await this.request(
          (id) => ({ type: 'call', id, method, args }),
          UPLOAD_TIMEOUT_MS,
        );
        return String(path);
      } catch (error) {
        if (!(error instanceof LinkDroppedError) || tries === MAX_UPLOAD_TRIES) throw error;
      }
    }
  }

  updatePush(subscription: unknown): Promise<unknown> {
    return this.request((id) =>
      subscription === null
        ? { type: 'push.unsubscribe', id }
        : { type: 'push.subscribe', id, subscription },
    );
  }

  listen(
    event: RemoteDesktopEvent | RemoteHostEvent,
    handler: (payload: unknown) => void,
  ): () => void {
    let handlers = this.listeners.get(event);
    if (!handlers) {
      handlers = new Set();
      this.listeners.set(event, handlers);
    }
    handlers.add(handler);
    return () => handlers.delete(handler);
  }

  openBridge(params: string): RemoteBridgeSocket {
    const socketId = this.nextId++;
    const socket = new RemoteBridgeSocket(
      socketId,
      (request) => {
        if (request.type === 'bridge.close' && this.waitingBridges.has(socketId))
          socket.closed(1000, '');
        else this.send(request);
      },
      () => {
        this.bridges.delete(socketId);
        this.waitingBridges.delete(socketId);
      },
    );
    this.bridges.set(socketId, socket);
    if (this.status.kind !== 'ready') {
      this.waitingBridges.set(socketId, params);
      return socket;
    }
    this.send({ type: 'bridge.open', socketId, params });
    return socket;
  }

  openTerminal(terminalId: string): RemoteTerminalChannel {
    this.terminals.get(terminalId)?.close();
    const terminal = new RemoteTerminalChannel(
      terminalId,
      (request) => {
        this.send(request);
      },
      () => {
        if (this.terminals.get(terminalId) === terminal) this.terminals.delete(terminalId);
      },
    );
    if (this.status.kind !== 'ready') {
      queueMicrotask(() => {
        terminal.disconnected();
      });
      return terminal;
    }
    this.terminals.set(terminalId, terminal);
    this.send({ type: 'terminal.open', terminalId });
    return terminal;
  }

  private readonly resume = () => {
    this.checkLine(WAKE_PATIENCE_MS);
  };

  private checkLine(patienceMs: number): void {
    if (document.visibilityState !== 'visible' || this.disposed) return;
    if (this.waitsForUser()) return;
    const link = this.link;
    if (link?.socket.readyState !== WebSocket.OPEN) {
      this.retry();
      return;
    }
    // A socket that died in the phone's sleep or a change of network still looks
    // open. The relay answers this ping itself, so silence means it is gone.
    const heardAt = this.lastReceivedAt;
    link.socket.send('ping');
    clearTimeout(this.lineTimer);
    this.lineTimer = setTimeout(() => {
      this.lineTimer = undefined;
      if (this.link === link && this.lastReceivedAt === heardAt) this.retry();
    }, patienceMs);
  }

  /** Resolves once the laptop answers calls. Rejects when only the user can bring it back. */
  private ready(): Promise<void> {
    return new Promise((resolve, reject) => {
      const settle = () => {
        if (this.disposed || this.waitsForUser())
          reject(new Error('Your laptop is not connected.'));
        else if (this.status.kind === 'ready') resolve();
        else return;
        stop();
      };
      const stop = this.onStatus(settle);
      settle();
    });
  }

  private request(
    build: (id: number) => RemoteRequest,
    timeoutMs = CALL_TIMEOUT_MS,
  ): Promise<unknown> {
    if (this.status.kind !== 'ready' || !this.link?.tunnel)
      return Promise.reject(new LinkDroppedError('Your laptop is not connected.'));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.calls.delete(id);
        reject(new Error('Your laptop did not answer in time.'));
      }, timeoutMs);
      this.calls.set(id, { resolve, reject, timer });
      this.send(build(id));
    });
  }

  private send(request: RemoteRequest): void {
    this.link?.tunnel?.send(request);
  }

  private setStatus(status: ConnectionStatus): void {
    if (this.disposed && status.kind !== 'error') return;
    this.status = status;
    for (const listener of this.statusListeners) listener(status);
  }

  private async connect(): Promise<void> {
    this.disconnect('Your laptop disconnected.');
    const generation = this.generation;
    this.setStatus(this.attempts > 1 ? { kind: 'offline' } : { kind: 'connecting' });
    try {
      this.device ??= await prepareDevice(this.handle, this.pin);
      if (generation !== this.generation) return;
      const socket = new WebSocket(relayUrl(this.handle));
      const link: Link = {
        socket,
        channel: null,
        tunnel: null,
        budget: new SendBudget(browserSendLimits(undefined)),
      };
      this.link = link;
      this.later(() => {
        if (this.link !== link || link.channel) return;
        this.setStatus({ kind: 'offline' });
        if (socket.readyState === WebSocket.CONNECTING) socket.close();
      }, HANDSHAKE_TIMEOUT_MS);
      socket.onopen = () => {
        if (this.link !== link) return;
        this.lineCheck = setInterval(() => {
          // A check already running may be the quicker one made on waking.
          if (this.lineTimer === undefined) this.checkLine(LINE_PATIENCE_MS);
        }, LINE_CHECK_MS);
      };
      let incoming = Promise.resolve();
      socket.onmessage = (event: MessageEvent<unknown>) => {
        const data = event.data;
        if (this.link !== link) return;
        this.lastReceivedAt = Date.now();
        if (data === 'pong') return;
        if (typeof data !== 'string' || data.length > MAX_RELAY_FRAME_BYTES) {
          socket.close();
          return;
        }
        incoming = incoming
          .then(() => this.receive(link, data))
          .catch((error: unknown) => {
            this.fail(link, error);
          });
      };
      // The laptop's last word (denied, removed, locked) arrives just before
      // the relay closes the socket, so it is read before the teardown.
      socket.onclose = () => {
        void incoming.then(() => {
          if (this.link !== link) return;
          this.disconnect('Your laptop disconnected.');
          if (this.disposed || this.waitsForUser()) return;
          // The first try is immediate: most drops are over by the time they are noticed.
          this.setStatus({ kind: this.attempts > 0 ? 'offline' : 'connecting' });
          const delay =
            this.attempts > 0 ? Math.min(RECONNECT_CAP_MS, 500 * 2 ** this.attempts) : 0;
          this.attempts++;
          this.later(() => void this.connect(), delay);
        });
      };
      socket.onerror = () => {
        socket.close();
      };
    } catch (error) {
      if (generation === this.generation)
        this.setStatus({
          kind: 'error',
          message: error instanceof Error ? error.message : 'Unable to start remote access.',
        });
    }
  }

  private async receive(link: Link, data: string): Promise<void> {
    const message: unknown = JSON.parse(data);
    if (!isRecord(message)) throw new Error('Invalid relay message.');
    if (message.type === 'relay-ready') {
      link.budget = new SendBudget(browserSendLimits(message.limits));
      // The socket stays open: the laptop's handshake arrives when it reconnects.
      if (message.laptopOnline === false) this.setStatus({ kind: 'offline' });
      return;
    }
    if (message.type === 'locked') {
      this.setStatus({ kind: 'error', message: 'Unable to connect. Wait a moment and retry.' });
      return;
    }
    if (message.type !== 'forward') throw new Error('Invalid relay response.');
    this.unansweredPings = 0;
    if (typeof message.deliveryId === 'number')
      link.socket.send(JSON.stringify({ type: 'received', deliveryId: message.deliveryId }));
    if (!link.channel) {
      await this.acceptLaptop(link, message.payload, typeof message.deliveryId === 'number');
      return;
    }
    const frame = await link.channel.decrypt(message.payload);
    if (this.link === link) await link.tunnel?.receive(frame);
  }

  private async acceptLaptop(
    link: Link,
    hello: unknown,
    relayCountsFrames: boolean,
  ): Promise<void> {
    const accepted = await acceptHostHello(this.handle, this.pin, hello);
    if (this.link !== link) return;
    const channel = accepted.channel;
    link.channel = channel;
    link.socket.send(JSON.stringify({ type: 'forward', payload: accepted.clientHello }));
    link.tunnel = new Tunnel({
      write: async (frame) => {
        const payload = await channel.encrypt(frame);
        if (this.link === link && link.socket.readyState === WebSocket.OPEN)
          link.socket.send(JSON.stringify({ type: 'forward', payload }));
      },
      deliver: (value) => {
        this.handleMessage(link, remoteMessage(value));
      },
      fail: () => {
        link.socket.close();
      },
      budget: link.budget,
      relayCountsFrames,
      maxReceiveChars: MAX_LAPTOP_PACKET_CHARS,
    });
    await this.introduce(link);
  }

  private handleMessage(link: Link, message: RemoteMessage): void {
    const fail = (error: unknown) => {
      this.fail(link, error);
    };
    switch (message.type) {
      case 'authorized':
        try {
          this.authorized(link, message);
        } catch (error) {
          fail(error);
        }
        return;
      case 'pairing':
        this.setStatus({ kind: 'pairing' });
        return;
      case 'locked':
        this.locked(message.takesCodes).catch(fail);
        return;
      case 'denied':
        this.setStatus({ kind: 'denied' });
        return;
      case 'removed':
        this.removed().catch(fail);
        return;
      case 'pong':
        return;
      case 'result': {
        const call = this.calls.get(message.id);
        if (!call) return;
        this.calls.delete(message.id);
        clearTimeout(call.timer);
        if (message.ok) call.resolve(message.value);
        else call.reject(new Error(message.error));
        return;
      }
      case 'event':
        for (const handler of this.listeners.get(message.event) ?? []) handler(message.payload);
        return;
      case 'bridge.opened':
        this.bridges.get(message.socketId)?.opened();
        return;
      case 'bridge.message':
        this.bridges.get(message.socketId)?.received(message.data);
        return;
      case 'bridge.closed':
        this.bridges.get(message.socketId)?.closed(message.code, message.reason);
        return;
      case 'terminal.message':
        this.terminals.get(message.terminalId)?.received(message.message);
        return;
    }
  }

  private authorized(link: Link, message: Extract<RemoteMessage, { type: 'authorized' }>): void {
    if (message.protocol < REMOTE_PROTOCOL_VERSION)
      throw new Error('Update DROIDEX on your laptop to use it from this browser.');
    if (message.protocol > REMOTE_PROTOCOL_VERSION)
      throw new Error('DROIDEX on your laptop is newer than this page. Reload to update it.');
    if (!this.device) return;
    this.attempts = 0;
    this.invite = undefined;
    this.device = { ...this.device, expiresAt: message.expiresAt };
    // The app opens without waiting for storage.
    writeDevice(this.device).catch((error: unknown) => {
      this.fail(link, error);
    });
    try {
      localStorage.setItem(LAST_HANDLE_KEY, this.handle);
    } catch {
      // Without storage the user opens their remote address directly next time.
    }
    clearInterval(this.heartbeat);
    this.heartbeat = setInterval(() => {
      if (this.unansweredPings === MAX_UNANSWERED_PINGS) {
        this.link?.socket.close();
        return;
      }
      this.unansweredPings++;
      this.send({ type: 'ping' });
    }, HEARTBEAT_MS);
    this.setStatus({ kind: 'ready', pushPublicKey: message.pushPublicKey });
    for (const [socketId, params] of this.waitingBridges)
      this.send({ type: 'bridge.open', socketId, params });
    this.waitingBridges.clear();
  }

  private async locked(takesCodes: boolean): Promise<void> {
    if (!this.device) return;
    this.invite = undefined;
    if (this.device.expiresAt > 0) this.wasTrusted = true;
    this.disconnectChannels('Unlock this browser to continue.');
    this.device = { ...this.device, expiresAt: 0 };
    await writeDevice(this.device);
    this.setStatus({
      kind: 'code',
      feedback: this.codeSent ? 'That code didn’t work. Wait for the next one and try again.' : '',
      wasTrusted: this.wasTrusted,
      takesCodes,
    });
  }

  /** The laptop forgot this browser, so its stored trust must not unlock it again. */
  private async removed(): Promise<void> {
    this.wasTrusted = false;
    this.disconnectChannels('This browser was removed.');
    this.setStatus({ kind: 'removed' });
    if (!this.device) return;
    this.device = { ...this.device, expiresAt: 0 };
    await writeDevice(this.device);
  }

  /** A declined, removed or failed browser stays put until the user acts. */
  private waitsForUser(): boolean {
    return (
      this.status.kind === 'denied' ||
      this.status.kind === 'removed' ||
      this.status.kind === 'error'
    );
  }

  private fail(link: Link, error: unknown): void {
    if (this.link !== link) return;
    this.setStatus({
      kind: 'error',
      message: error instanceof Error ? error.message : 'The secure connection failed.',
    });
    link.socket.close();
  }

  private later(callback: () => void, delayMs: number): void {
    this.timers.push(setTimeout(callback, delayMs));
  }

  private disconnect(reason: string): void {
    this.generation++;
    for (const timer of this.timers) clearTimeout(timer);
    this.timers = [];
    clearInterval(this.heartbeat);
    clearInterval(this.lineCheck);
    clearTimeout(this.lineTimer);
    this.lineTimer = undefined;
    this.unansweredPings = 0;
    const link = this.link;
    this.link = null;
    link?.tunnel?.close();
    link?.socket.close();
    this.disconnectChannels(reason);
  }

  private disconnectChannels(reason: string): void {
    for (const call of this.calls.values()) {
      clearTimeout(call.timer);
      call.reject(new LinkDroppedError(reason));
    }
    this.calls.clear();
    for (const [socketId, socket] of [...this.bridges])
      if (!this.waitingBridges.has(socketId)) socket.closed(1006, reason);
    for (const terminal of [...this.terminals.values()]) terminal.disconnected();
  }
}

function relayUrl(handle: string): string {
  const configured: unknown = import.meta.env.VITE_REMOTE_RELAY_URL;
  const url = new URL(
    typeof configured === 'string' && configured.trim() ? configured : DEFAULT_RELAY_URL,
  );
  const local = url.hostname === 'localhost' || url.hostname === '127.0.0.1';
  if (url.protocol !== 'wss:' && !(local && url.protocol === 'ws:'))
    throw new Error('Remote access requires a secure WebSocket relay.');
  if (url.username || url.password || url.search || url.hash)
    throw new Error('Invalid relay configuration.');
  url.pathname = `/v1/handles/${encodeURIComponent(handle)}/socket`;
  return url.href;
}
