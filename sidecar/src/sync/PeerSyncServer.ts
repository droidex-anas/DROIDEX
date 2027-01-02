import { timingSafeEqual } from 'node:crypto';
import { once } from 'node:events';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Duplex } from 'node:stream';
import { WebSocketServer, type WebSocket } from 'ws';
import { ZodError } from 'zod';
import { errMsg } from '../errors.js';
import {
  OBJECT_HASH,
  PEER_JSON_LIMIT,
  PEER_OBJECT_LIMIT,
  peerIdsSchema,
  type PeerHello,
  type PeerManifest,
  type PeerSessionBundle,
  type PeerSyncHost,
} from './peerSyncProtocol.js';
import { sha256 } from './transcriptMerge.js';

const SESSION_PAGE_BYTES = PEER_JSON_LIMIT / 2;

class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export async function readCapped(
  stream: AsyncIterable<Uint8Array>,
  limit: number,
): Promise<Buffer> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of stream) {
    size += chunk.byteLength;
    if (size > limit) throw new HttpError(413, 'too large');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

/** The authenticated HTTP and WebSocket surface other devices read this one through. */
export class PeerSyncServer {
  private readonly secretDigest: Buffer;
  private readonly sockets = new WebSocketServer({
    noServer: true,
    maxPayload: PEER_JSON_LIMIT,
  });
  private readonly server = createServer((request, response) => {
    void this.serve(request, response);
  });

  constructor(
    private readonly options: {
      bindHost: string;
      port: number;
      secret: string;
      host: PeerSyncHost;
      hello: () => PeerHello;
      manifest: () => Promise<PeerManifest>;
      onSocket: (socket: WebSocket) => void;
    },
  ) {
    this.secretDigest = digest(`Bearer ${options.secret}`);
    this.server.on('upgrade', (request, socket, head) => {
      this.upgrade(request, socket, head);
    });
  }

  /** Resolves with the bound port. */
  async listen(): Promise<number> {
    this.server.listen(this.options.port, this.options.bindHost);
    await once(this.server, 'listening');
    return (this.server.address() as AddressInfo).port;
  }

  async close(): Promise<void> {
    for (const socket of this.sockets.clients) socket.terminate();
    if (!this.server.listening) return;
    const closed = once(this.server, 'close');
    this.server.close();
    this.server.closeAllConnections();
    await closed;
  }

  private authorized(request: IncomingMessage): boolean {
    return timingSafeEqual(digest(request.headers.authorization ?? ''), this.secretDigest);
  }

  private upgrade(request: IncomingMessage, socket: Duplex, head: Buffer): void {
    socket.on('error', () => socket.destroy());
    if (!this.authorized(request)) refuseUpgrade(socket, '401 Unauthorized');
    else if (request.url !== '/sync/ws') refuseUpgrade(socket, '404 Not Found');
    else this.sockets.handleUpgrade(request, socket, head, this.options.onSocket);
  }

  private async serve(request: IncomingMessage, response: ServerResponse): Promise<void> {
    try {
      if (!this.authorized(request)) throw new HttpError(401, 'unauthorized');
      const body = await this.answer(request);
      const binary = Buffer.isBuffer(body);
      response
        .writeHead(200, {
          'content-type': binary ? 'application/octet-stream' : 'application/json',
          'cache-control': 'no-store',
        })
        .end(binary ? body : JSON.stringify(body));
    } catch (error) {
      const status = error instanceof HttpError ? error.status : 500;
      if (status === 500) console.error('Peer sync could not answer a request:', error);
      // The body may be unread, so the connection cannot carry another request.
      response
        .writeHead(status, { 'content-type': 'text/plain', connection: 'close' })
        .end(error instanceof HttpError ? error.message : 'internal error');
    }
  }

  private async answer(request: IncomingMessage): Promise<unknown> {
    const { host } = this.options;
    const url = new URL(request.url ?? '/', 'http://peer');
    const [, root, route, encodedId, ...rest] = url.pathname.split('/');
    if (root === 'sync' && rest.length === 0) {
      const target = `${request.method ?? ''} ${route ?? ''}`;
      if (encodedId === undefined) {
        if (target === 'GET hello') return this.options.hello();
        if (target === 'GET manifest') return this.options.manifest();
        if (target === 'GET teammates') return host.listTeammates();
        if (target === 'POST memories') return host.readMemories(await readIds(request));
        if (target === 'POST artifacts') return host.readArtifacts(await readIds(request));
      } else if (target === 'GET object') {
        if (!OBJECT_HASH.test(encodedId)) throw new HttpError(400, 'invalid object hash');
        const data = await host.readObject(encodedId);
        if (!data) throw new HttpError(404, 'not found');
        if (data.byteLength > PEER_OBJECT_LIMIT) throw new HttpError(413, 'too large');
        return data;
      } else if (target === 'GET session') {
        const fromLine = Number(url.searchParams.get('fromLine') ?? 0);
        if (!Number.isSafeInteger(fromLine) || fromLine < 0)
          throw new HttpError(400, 'invalid fromLine');
        const bundle = await host.readSessionBundle(decodeId(encodedId), fromLine);
        if (!bundle) throw new HttpError(404, 'not found');
        return firstPage(bundle);
      }
    }
    throw new HttpError(404, 'not found');
  }
}

const digest = (value: string) => Buffer.from(sha256(value), 'hex');

function refuseUpgrade(socket: Duplex, status: string): void {
  socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
}

function decodeId(encoded: string): string {
  try {
    return decodeURIComponent(encoded);
  } catch {
    throw new HttpError(400, 'invalid session id');
  }
}

async function readIds(request: IncomingMessage): Promise<string[]> {
  // Left open on overflow, so the refusal still reaches the sender.
  const body = await readCapped(request.iterator({ destroyOnReturn: false }), PEER_JSON_LIMIT);
  try {
    return peerIdsSchema.parse(JSON.parse(body.toString('utf8'))).ids;
  } catch (error) {
    throw new HttpError(400, error instanceof ZodError ? 'invalid ids' : errMsg(error));
  }
}

/** As many lines as fit one response, and always at least one. */
function firstPage(bundle: PeerSessionBundle): PeerSessionBundle {
  let bytes = 0;
  const end = bundle.lines.findIndex((line, index) => {
    bytes += Buffer.byteLength(line);
    return index > 0 && bytes > SESSION_PAGE_BYTES;
  });
  return end === -1 ? bundle : { ...bundle, lines: bundle.lines.slice(0, end) };
}
