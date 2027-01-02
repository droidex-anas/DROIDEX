import { WebSocket } from 'ws';
import { z } from 'zod';
import type { Teammate } from '@droidex/protocol';
import { errMsg } from '../errors.js';
import { readCapped } from './PeerSyncServer.js';
import {
  PEER_JSON_LIMIT,
  PEER_OBJECT_LIMIT,
  peerArtifactBundleSchema,
  peerManifestSchema,
  peerMemoryRowSchema,
  peerSessionBundleSchema,
  peerTeammatesSchema,
  type PeerArtifactBundle,
  type PeerManifest,
  type PeerMemoryRow,
  type PeerSessionBundle,
} from './peerSyncProtocol.js';
import { sha256 } from './transcriptMerge.js';

const MIN_RETRY_MS = 1000;
const MAX_RETRY_MS = 30_000;
const REQUEST_TIMEOUT_MS = 60_000;
const IDS_PER_REQUEST = 200;

/** One configured peer: a socket that reconnects, and reads over HTTP. */
export class PeerSyncClient {
  /** Known once the peer has said hello, and kept while it is away. */
  deviceId?: string;
  lastError?: string;
  private socket?: WebSocket;
  private retryTimer?: NodeJS.Timeout;
  private retryMs = MIN_RETRY_MS;
  private readonly base: string;

  constructor(
    readonly url: string,
    private readonly secret: string,
    /** Ends the client: no reconnect, and its requests are cancelled. */
    private readonly signal: AbortSignal,
    private readonly onSocket: (socket: WebSocket) => void,
  ) {
    this.base = url.replace(/\/+$/, '');
    signal.addEventListener('abort', () => {
      clearTimeout(this.retryTimer);
      this.socket?.terminate();
    });
  }

  get connected(): boolean {
    return this.socket?.readyState === WebSocket.OPEN;
  }

  /** Connects now, unless it already is or is about to be. */
  connect(): void {
    if (this.signal.aborted || this.socket) return;
    clearTimeout(this.retryTimer);
    const socket = new WebSocket(`${this.base.replace(/^http/, 'ws')}/sync/ws`, {
      headers: { authorization: `Bearer ${this.secret}` },
      handshakeTimeout: 10_000,
      maxPayload: PEER_JSON_LIMIT,
    });
    this.socket = socket;
    socket.on('open', () => {
      this.onSocket(socket);
    });
    socket.on('error', (error) => {
      // An asleep peer fails every retry the same way; say it once.
      if (this.lastError !== error.message && !this.signal.aborted)
        console.warn(`Peer sync cannot reach ${this.url}: ${error.message}`);
      this.lastError = error.message;
    });
    socket.on('close', () => {
      this.socket = undefined;
      if (this.signal.aborted) return;
      this.retryTimer = setTimeout(() => {
        this.connect();
      }, this.retryMs);
      this.retryTimer.unref();
      this.retryMs = Math.min(this.retryMs * 2, MAX_RETRY_MS);
    });
  }

  /** The peer said hello, so the connection works. */
  accepted(deviceId: string): void {
    this.deviceId = deviceId;
    this.lastError = undefined;
    this.retryMs = MIN_RETRY_MS;
  }

  manifest(): Promise<PeerManifest> {
    return this.json('manifest', peerManifestSchema);
  }

  teammates(): Promise<Teammate[]> {
    return this.json('teammates', peerTeammatesSchema);
  }

  memories(ids: readonly string[]): Promise<PeerMemoryRow[]> {
    return this.byIds('memories', ids, peerMemoryRowSchema);
  }

  artifacts(ids: readonly string[]): Promise<PeerArtifactBundle[]> {
    return this.byIds('artifacts', ids, peerArtifactBundleSchema);
  }

  session(appSessionId: string, fromLine: number): Promise<PeerSessionBundle> {
    return this.json(
      `session/${encodeURIComponent(appSessionId)}?fromLine=${String(fromLine)}`,
      peerSessionBundleSchema,
    );
  }

  async object(hash: string): Promise<Buffer> {
    const data = await this.request(`object/${hash}`);
    if (sha256(data) !== hash) throw new Error(`Peer sent the wrong bytes for object ${hash}.`);
    return data;
  }

  private async byIds<T extends z.ZodTypeAny>(
    path: string,
    ids: readonly string[],
    item: T,
  ): Promise<z.output<T>[]> {
    const found: z.output<T>[] = [];
    for (let start = 0; start < ids.length; start += IDS_PER_REQUEST) {
      const body = JSON.stringify({ ids: ids.slice(start, start + IDS_PER_REQUEST) });
      found.push(...(await this.json(path, z.array(item), body)));
    }
    return found;
  }

  private async json<T extends z.ZodTypeAny>(
    path: string,
    schema: T,
    body?: string,
  ): Promise<z.output<T>> {
    const data = await this.request(path, body);
    try {
      return schema.parse(JSON.parse(data.toString('utf8'))) as z.output<T>;
    } catch (error) {
      throw new Error(`Peer sent an invalid answer for ${path}: ${errMsg(error)}`, {
        cause: error,
      });
    }
  }

  private async request(path: string, body?: string): Promise<Buffer> {
    const response = await fetch(`${this.base}/sync/${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { authorization: `Bearer ${this.secret}` },
      body,
      redirect: 'error',
      signal: AbortSignal.any([this.signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]),
    });
    if (!response.ok || !response.body) {
      await response.body?.cancel();
      throw new Error(`Peer answered ${path} with ${String(response.status)}.`);
    }
    return readCapped(response.body, PEER_OBJECT_LIMIT);
  }
}
