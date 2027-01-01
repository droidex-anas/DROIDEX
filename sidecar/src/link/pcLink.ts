import { randomUUID } from 'node:crypto';
import WebSocket from 'ws';
import {
  LINK_IDLE_CLOSE_MS,
  LINK_MAX_AGE_MS,
  LINK_MAX_MESSAGE_BYTES,
  LINK_SEND_LIMITS,
  parseLinkWireMessage,
  type LinkWelcomeMessage,
  type LinkWireMessage,
  type ListSyncOutput,
  type PcInfo,
  type PcKind,
  type PingOutput,
} from '../../../packages/protocol/src/link.js';
import {
  acceptHostHello,
  browserSendLimits,
  createHostHello,
  fingerprint,
  finishHostHello,
  MAX_RELAY_FRAME_BYTES,
  SendBudget,
  signIdentity,
  Tunnel,
  verifyIdentity,
  type HostHandshake,
  type SecureChannel,
  type SendLimits,
} from '../../../packages/remote/src/index.js';
import { claimHandle, rawText, RelayConnection } from '../remote/relayConnection.js';
import { JoinManager, type PendingAllow } from './joinLink.js';
import { CallDispatcher, LINK_CALLS, type LinkCallDef } from './linkCalls.js';
import { LinkClosedError, PcLink } from './linkChannel.js';
import { pcAddressFromKey, PcList, type PcListStorage } from './pcList.js';

export { LinkClosedError, PcLink } from './linkChannel.js';

const RECONNECT_DELAY_MS = 250;

interface IncomingPeer {
  hs: HostHandshake;
  channel?: SecureChannel;
  tunnel?: Tunnel;
  link?: PcLink;
  queue: Promise<void>;
}

function capLimits(limits: SendLimits): SendLimits {
  return {
    bytesPerSecond: Math.min(limits.bytesPerSecond, LINK_SEND_LIMITS.bytesPerSecond),
    framesPerSecond: Math.min(limits.framesPerSecond, LINK_SEND_LIMITS.framesPerSecond),
  };
}

export interface LinkNodeOptions extends PcListStorage {
  relayUrl: string;
  name: string;
  kind: PcKind;
  calls?: Readonly<Record<string, LinkCallDef>>;
  idleCloseMs?: number;
  maxLinkAgeMs?: number;
  onStatus?: (status: 'connecting' | 'connected' | 'error', error?: string) => void;
}

export class LinkNode {
  readonly pcList: PcList;
  readonly joins: JoinManager;
  readonly dispatcher: CallDispatcher;
  private readonly relayUrl: string;
  private readonly idleCloseMs: number;
  private readonly maxLinkAgeMs: number;
  private readonly onStatus?: LinkNodeOptions['onStatus'];
  private host: RelayConnection | null = null;
  private incoming = new Map<string, IncomingPeer>();
  private linksByPcId = new Map<string, PcLink>();
  private outgoingSockets = new Set<WebSocket>();

  private constructor(pcList: PcList, options: LinkNodeOptions) {
    this.pcList = pcList;
    this.joins = new JoinManager(pcList.me);
    this.dispatcher = new CallDispatcher(pcList, options.calls ?? LINK_CALLS);
    this.relayUrl = options.relayUrl;
    this.idleCloseMs = options.idleCloseMs ?? LINK_IDLE_CLOSE_MS;
    this.maxLinkAgeMs = options.maxLinkAgeMs ?? LINK_MAX_AGE_MS;
    this.onStatus = options.onStatus;
  }

  static async create(options: LinkNodeOptions): Promise<LinkNode> {
    const pcList = await PcList.create(options);
    return new LinkNode(pcList, options);
  }

  get me(): PcInfo {
    return this.pcList.me;
  }

  async start(): Promise<void> {
    await claimHandle(this.relayUrl, this.me.address, this.pcList.identity);
    const budget = new SendBudget(LINK_SEND_LIMITS);
    await new Promise<void>((resolve, reject) => {
      let settled = false;
      const host = new RelayConnection(
        () => ({ origin: this.relayUrl, handle: this.me.address, identity: this.pcList.identity }),
        {
          status: (status, error) => {
            this.onStatus?.(status, error);
            if (!settled && status === 'connected') {
              settled = true;
              resolve();
            } else if (!settled && status === 'error') {
              settled = true;
              reject(new Error(error ?? 'Could not connect to the relay.'));
            }
          },
          open: async (peerId, isCurrent) => {
            const hs = await createHostHello(this.me.address, this.pcList.identity);
            if (!isCurrent()) return;
            this.incoming.set(peerId, { hs, queue: Promise.resolve() });
            host.send({ type: 'forward', peerId, payload: hs.hello });
          },
          payload: (peerId, value) => {
            const peer = this.incoming.get(peerId);
            if (!peer) return;
            peer.queue = peer.queue
              .then(() => this.handleIncoming(peerId, peer, value, budget))
              .catch(() => {
                this.cutIncoming(peerId);
              });
          },
          close: (peerId) => {
            this.incoming.get(peerId)?.link?.end('remote-closed');
            this.incoming.delete(peerId);
          },
          disconnected: () => {
            for (const peer of this.incoming.values()) peer.link?.end('relay-disconnected');
            this.incoming.clear();
          },
        },
      );
      this.host = host;
      host.start();
    });
  }

  stop(): void {
    this.host?.stop();
    this.host = null;
    for (const link of [...this.linksByPcId.values()]) link.end('stopped');
    this.linksByPcId.clear();
    for (const ws of [...this.outgoingSockets]) ws.close();
    this.outgoingSockets.clear();
  }

  invite(kind: PcKind): { link: string; expiresAt: number } {
    return this.joins.createInvite(kind);
  }

  listPendingAllows(): PendingAllow[] {
    return this.joins.listPendingAllows();
  }

  async join(
    linkString: string,
  ): Promise<{ status: 'joined'; pc: PcInfo } | { status: 'pending'; pc: PcInfo; message: string }> {
    const parsed = JoinManager.parseLink(linkString);
    if (parsed.id === this.me.id) {
      throw new Error('You cannot join a PC to itself.');
    }
    const result = await this.dialInternal(
      { address: parsed.address, id: parsed.id },
      parsed.secret,
    );
    if (result.status === 'pending') {
      await this.pcList.setPendingInviter(result.pc);
      return result;
    }
    await this.pcList.acceptWelcomeList(result.welcome.pc, result.welcome.list, result.welcome.mayControl);
    this.registerLink(result.link);
    if (this.me.kind === 'computer') {
      await this.syncOverLink(result.link).catch(() => undefined);
    }
    return { status: 'joined', pc: result.welcome.pc };
  }

  async allow(nameOrId: string): Promise<PcInfo> {
    const pending = this.joins.takePendingAllow(nameOrId);
    if (!pending) {
      throw new Error(`No pending join request for "${nameOrId}". Ask that computer to join first.`);
    }
    await this.pcList.addPc(pending.pc);
    await this.getOrDialLink(pending.pc.id);
    await this.syncAllConnected();
    return pending.pc;
  }

  async remove(nameOrId: string): Promise<PcInfo> {
    const target = this.pcList.findByNameOrId(nameOrId);
    if (!target) {
      throw new Error(`No PC named "${nameOrId}" is on your list.`);
    }
    await this.pcList.removePc(target.id);
    this.disconnectPc(target.id);
    await this.syncAllConnected();
    return target;
  }

  async setMayControl(nameOrId: string, enabled: boolean): Promise<PcInfo> {
    const target = this.pcList.findByNameOrId(nameOrId);
    if (!target) {
      throw new Error(`No PC named "${nameOrId}" is on your list.`);
    }
    await this.pcList.setMayControl(target.id, enabled);
    const existing = this.linksByPcId.get(target.id);
    if (existing && !existing.closed) {
      await this.syncOverLink(existing).catch(() => undefined);
    }
    return target;
  }

  async ping(targetNameOrId: string): Promise<{ pc: PcInfo; ms: number; pong: PingOutput }> {
    const target = this.resolveTarget(targetNameOrId);
    const start = performance.now();
    const pong = (await this.call(target.id, 'ping', { sentAt: Date.now() })) as PingOutput;
    return { pc: target, ms: Math.round(performance.now() - start), pong };
  }

  async call(
    targetNameOrId: string,
    method: string,
    args: unknown,
    options?: { callId?: string; progress?: (value: unknown) => void; timeoutMs?: number },
  ): Promise<unknown> {
    const target = this.resolveTarget(targetNameOrId);
    const callId = options?.callId ?? randomUUID();
    const link = await this.getOrDialLink(target.id);
    try {
      return await link.call(method, args, { ...options, callId });
    } catch (error) {
      if (!(error instanceof LinkClosedError)) throw error;
      if (this.pcList.isRemoved(target.id) || !this.pcList.getActive(target.id)) throw error;
      await new Promise((r) => setTimeout(r, RECONNECT_DELAY_MS));
      const fresh = await this.getOrDialLink(target.id, true);
      return fresh.call(method, args, { ...options, callId });
    }
  }

  /** Directly dials an address/id without checking local list (for testing refusals). */
  async dialRaw(to: Pick<PcInfo, 'address' | 'id'>, joinSecret?: string): Promise<PcLink> {
    const res = await this.dialInternal(to, joinSecret);
    if (res.status === 'pending') throw new Error(res.message);
    return res.link;
  }

  private resolveTarget(nameOrId: string): PcInfo {
    const target = this.pcList.findByNameOrId(nameOrId);
    if (!target) {
      throw new Error(`No PC named "${nameOrId}" is on your list. Run "pcs" to see linked PCs.`);
    }
    return target;
  }

  private async getOrDialLink(pcId: string, forceFresh = false): Promise<PcLink> {
    const existing = this.linksByPcId.get(pcId);
    if (existing && !existing.closed && !forceFresh) {
      if (Date.now() - existing.openedAt < this.maxLinkAgeMs || existing.busy) {
        return existing;
      }
      existing.end('daily-renew');
    }
    const peer = this.pcList.getActive(pcId);
    if (!peer || peer.id === this.me.id) {
      throw new Error('That PC is not on your list.');
    }
    const result = await this.dialInternal(peer);
    if (result.status === 'pending') {
      throw new Error(result.message);
    }
    if (result.welcome.pc.kind === 'computer') {
      await this.pcList.mergeRemoteList(
        peer.id,
        result.welcome.list,
        result.welcome.mayControl,
      );
    }
    this.registerLink(result.link);
    if (this.me.kind === 'computer') {
      await this.syncOverLink(result.link).catch(() => undefined);
    }
    return result.link;
  }

  private async syncOverLink(link: PcLink): Promise<void> {
    if (this.me.kind !== 'computer') return;
    const out = (await link.call('list.sync', {
      list: this.pcList.exportListFor(link.pc.kind),
      mayControl: this.pcList.mayControl(link.pc.id),
    })) as ListSyncOutput;
    if (link.pc.kind === 'computer') {
      await this.pcList.mergeRemoteList(link.pc.id, out.list, out.mayControl);
    }
  }

  private async syncAllConnected(): Promise<void> {
    if (this.me.kind !== 'computer') return;
    const links = [...this.linksByPcId.values()].filter((l) => !l.closed);
    await Promise.allSettled(links.map((link) => this.syncOverLink(link)));
  }

  private registerLink(link: PcLink): void {
    const prev = this.linksByPcId.get(link.pc.id);
    if (prev && prev !== link && !prev.closed) {
      prev.end('replaced');
    }
    this.linksByPcId.set(link.pc.id, link);
  }

  private disconnectPc(pcId: string): void {
    const link = this.linksByPcId.get(pcId);
    if (link) {
      this.linksByPcId.delete(pcId);
      link.end('removed');
    }
    for (const [peerId, peer] of this.incoming) {
      if (peer.link?.pc.id === pcId) this.cutIncoming(peerId);
    }
  }

  private cutIncoming(peerId: string): void {
    const peer = this.incoming.get(peerId);
    this.incoming.delete(peerId);
    peer?.link?.end('disconnected');
    this.host?.send({ type: 'disconnect-peer', peerId });
  }

  private async handleIncoming(
    peerId: string,
    peer: IncomingPeer,
    value: unknown,
    budget: SendBudget,
  ): Promise<void> {
    if (!peer.channel) {
      const channel = await finishHostHello(this.me.address, peer.hs, value);
      peer.channel = channel;
      peer.tunnel = new Tunnel({
        budget,
        maxReceiveChars: LINK_MAX_MESSAGE_BYTES,
        fail: () => {
          this.cutIncoming(peerId);
        },
        drained: () => {
          peer.link?.drain();
        },
        write: async (frame) => {
          this.host?.send({ type: 'forward', peerId, payload: await channel.encrypt(frame) });
        },
        deliver: (raw) => {
          if (peer.link) {
            try {
              peer.link.receive(raw);
            } catch {
              this.cutIncoming(peerId);
            }
          } else {
            peer.queue = peer.queue
              .then(() => this.admitIncoming(peerId, peer, raw))
              .catch(() => {
                this.cutIncoming(peerId);
              });
          }
        },
      });
      return;
    }
    if (!peer.tunnel) return;
    await peer.tunnel.receive(await peer.channel.decrypt(value));
  }

  private async verifyIncomingHello(
    peer: IncomingPeer,
    raw: unknown,
  ): Promise<{ pc: PcInfo; joinSecret?: string } | null> {
    const msg = parseLinkWireMessage(raw);
    if (msg.type !== 'hello' || !peer.channel || !peer.tunnel) return null;
    const derivedId = await fingerprint(msg.pc.key);
    const derivedAddr = await pcAddressFromKey(msg.pc.key);
    if (derivedId !== msg.pc.id || derivedAddr !== msg.pc.address) return null;
    if (!(await verifyIdentity(msg.pc.key, peer.channel.challenge, msg.signature))) return null;
    if (this.pcList.isRemoved(msg.pc.id) || msg.pc.id === this.me.id) return null;
    return { pc: msg.pc, joinSecret: msg.joinSecret };
  }

  private async resolveIncomingPeer(
    peer: IncomingPeer,
    verified: { pc: PcInfo; joinSecret?: string },
  ): Promise<{ status: 'admit'; pc: PcInfo } | { status: 'pending' } | { status: 'reject' }> {
    let trusted = this.pcList.getActive(verified.pc.id);
    if (
      !trusted &&
      this.pcList.pendingInviter?.id === verified.pc.id &&
      verified.pc.kind === 'computer'
    ) {
      await this.pcList.acceptWelcomeList(verified.pc, { adds: [], removes: [] });
      trusted = this.pcList.getActive(verified.pc.id);
    }
    if (trusted) return { status: 'admit', pc: trusted };
    if (!verified.joinSecret) return { status: 'reject' };
    const invitedKind = this.joins.consumeInvite(verified.joinSecret);
    if (!invitedKind) return { status: 'reject' };
    if (invitedKind === 'worker') {
      const workerInfo: PcInfo = { ...verified.pc, kind: 'worker' };
      await this.pcList.addPc(workerInfo);
      const added = this.pcList.getActive(workerInfo.id);
      return added ? { status: 'admit', pc: added } : { status: 'reject' };
    }
    this.joins.recordPendingAllow({ ...verified.pc, kind: 'computer' });
    peer.tunnel?.send({
      type: 'pending',
      pc: this.me,
      message: `Waiting for ${this.me.name} to allow ${verified.pc.name}.`,
    });
    await peer.tunnel?.flush();
    return { status: 'pending' };
  }

  private async admitIncoming(peerId: string, peer: IncomingPeer, raw: unknown): Promise<void> {
    const verified = await this.verifyIncomingHello(peer, raw);
    if (!verified || !peer.tunnel) {
      this.cutIncoming(peerId);
      return;
    }
    const decision = await this.resolveIncomingPeer(peer, verified);
    if (decision.status === 'pending') return;
    if (decision.status === 'reject') {
      this.cutIncoming(peerId);
      return;
    }
    const trustedPeer = decision.pc;

    this.host?.send({ type: 'authorize-peer', peerId });
    const pc = trustedPeer;
    const link = new PcLink(
      pc,
      peer.tunnel,
      (callId, method, args, progress) =>
        this.dispatcher.dispatch(pc.id, callId, method, args, progress),
      () => {
        if (this.linksByPcId.get(pc.id) === link) this.linksByPcId.delete(pc.id);
        this.host?.send({ type: 'disconnect-peer', peerId });
        this.incoming.delete(peerId);
      },
      this.idleCloseMs,
    );
    peer.link = link;
    this.registerLink(link);
    link.send({
      type: 'welcome',
      pc: this.me,
      as: pc.kind,
      list: this.pcList.exportListFor(pc.kind),
      mayControl: this.pcList.mayControl(pc.id),
    });
  }

  private dialInternal(
    to: Pick<PcInfo, 'address' | 'id'>,
    joinSecret?: string,
  ): Promise<
    | { status: 'connected'; link: PcLink; welcome: LinkWelcomeMessage }
    | { status: 'pending'; pc: PcInfo; message: string }
  > {
    return new Promise((resolve, reject) => {
      const url = new URL(this.relayUrl);
      url.pathname = `/v1/handles/${to.address}/socket`;
      const ws = new WebSocket(url, { maxPayload: MAX_RELAY_FRAME_BYTES, handshakeTimeout: 8000 });
      this.outgoingSockets.add(ws);

      let channel: SecureChannel | undefined;
      let tunnel: Tunnel | undefined;
      let link: PcLink | undefined;
      let settled = false;
      let limits: SendLimits = LINK_SEND_LIMITS;
      let queue = Promise.resolve();

      const finishReject = (error: unknown) => {
        if (settled) return;
        settled = true;
        reject(error instanceof Error ? error : new Error(String(error)));
        ws.close();
      };

      const timeout = setTimeout(() => {
        finishReject(new Error(`Timed out connecting to ${to.address}.`));
      }, 10_000);
      timeout.unref();

      ws.on('error', (err) => {
        clearTimeout(timeout);
        finishReject(new Error(`Could not connect to ${to.address}: ${err.message}`));
      });

      ws.on('close', (_code, why) => {
        clearTimeout(timeout);
        this.outgoingSockets.delete(ws);
        link?.end('socket-closed');
        if (!settled) {
          const reason = why.toString('utf8');
          finishReject(
            new Error(
              reason
                ? `Connection refused by ${to.address}: ${reason}`
                : `Connection refused by ${to.address}.`,
            ),
          );
        }
      });

      ws.on('message', (raw) => {
        queue = queue
          .then(async () => {
            const text = rawText(raw);
            if (text === 'pong') return;
            const frame = JSON.parse(text) as { type?: string; limits?: unknown; payload?: unknown };
            if (frame.type === 'relay-ready') {
              limits = capLimits(browserSendLimits(frame.limits));
              return;
            }
            if (frame.type !== 'forward') return;
            if (!channel || !tunnel) {
              const opened = await acceptHostHello(to.address, to.id, frame.payload);
              const activeChannel = opened.channel;
              channel = activeChannel;
              ws.send(JSON.stringify({ type: 'forward', payload: opened.clientHello }));
              const activeTunnel = new Tunnel({
                budget: new SendBudget(limits),
                maxReceiveChars: LINK_MAX_MESSAGE_BYTES,
                fail: () => {
                  ws.close();
                },
                drained: () => {
                  link?.drain();
                },
                write: async (tunnelFrame) => {
                  if (ws.readyState !== WebSocket.OPEN) throw new LinkClosedError();
                  ws.send(
                    JSON.stringify({
                      type: 'forward',
                      payload: await activeChannel.encrypt(tunnelFrame),
                    }),
                  );
                },
                deliver: (rawMsg) => {
                  if (link) {
                    try {
                      link.receive(rawMsg);
                    } catch {
                      ws.close();
                    }
                    return;
                  }
                  const msg = parseLinkWireMessage(rawMsg);
                  if (msg.type === 'pending') {
                    clearTimeout(timeout);
                    settled = true;
                    ws.close();
                    resolve({ status: 'pending', pc: msg.pc, message: msg.message });
                    return;
                  }
                  if (msg.type === 'welcome') {
                    clearTimeout(timeout);
                    settled = true;
                    const created = new PcLink(
                      msg.pc,
                      activeTunnel,
                      (callId, method, args, progress) =>
                        this.dispatcher.dispatch(msg.pc.id, callId, method, args, progress),
                      () => {
                        if (this.linksByPcId.get(msg.pc.id) === created) {
                          this.linksByPcId.delete(msg.pc.id);
                        }
                        ws.close();
                      },
                      this.idleCloseMs,
                    );
                    link = created;
                    resolve({ status: 'connected', link: created, welcome: msg });
                    return;
                  }
                  finishReject(new Error('Unexpected message before welcome.'));
                },
              });
              tunnel = activeTunnel;
              const helloMsg: LinkWireMessage = {
                type: 'hello',
                pc: this.me,
                signature: await signIdentity(
                  this.pcList.identity.privateKey,
                  activeChannel.challenge,
                ),
              };
              if (joinSecret) helloMsg.joinSecret = joinSecret;
              activeTunnel.send(helloMsg);
              return;
            }
            await tunnel.receive(await channel.decrypt(frame.payload));
          })
          .catch((error: unknown) => {
            clearTimeout(timeout);
            finishReject(error);
          });
      });
    });
  }
}
