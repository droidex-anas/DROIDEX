// Runs DROIDEX's real relay room (relay/src/room.ts) under plain Node on 127.0.0.1.
import { mkdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import type { AddressInfo } from 'node:net';
import { dirname } from 'node:path';
import { RelayRoom } from '../relay/src/room.ts';

const { WebSocketServer } = createRequire(new URL('../sidecar/package.json', import.meta.url))('ws') as {
  WebSocketServer: new (opts: { server: ReturnType<typeof createServer> }) => {
    on: (event: string, listener: (...args: any[]) => void) => void;
    close: () => void;
  };
};

const DELAY_MS = Math.max(0, Number(process.env.DELAY_MS ?? 0) || 0);
const later = (run: () => void) => {
  if (DELAY_MS > 0) setTimeout(run, DELAY_MS);
  else run();
};

class EdgeSocket {
  peer?: (text: string) => void;
  attachment: unknown;
  readyState = 1;
  onclose?: (code?: number, reason?: string) => void;

  send(text: string): void {
    this.peer?.(text);
  }
  close(code?: number, reason?: string): void {
    this.readyState = 3;
    this.onclose?.(code, reason);
  }
  serializeAttachment(value: unknown): void {
    this.attachment = structuredClone(value);
  }
  deserializeAttachment(): unknown {
    return this.attachment;
  }
}

const PlainResponse = globalThis.Response;
Object.assign(globalThis, {
  WebSocketPair: class {
    0 = new EdgeSocket();
    1 = new EdgeSocket();
  },
  WebSocketRequestResponsePair: class {},
  Response: class extends PlainResponse {
    webSocket?: unknown;
    constructor(body: BodyInit | null, init?: ResponseInit & { webSocket?: unknown }) {
      super(init?.status === 101 ? null : body, init?.status === 101 ? {} : init);
      if (init?.status === 101) this.webSocket = init.webSocket;
    }
  },
});

const rooms = new Map<string, RelayRoom>();
function roomFor(handle: string): RelayRoom {
  let room = rooms.get(handle);
  if (!room) {
    const disk = new Map<string, unknown>();
    const sockets: EdgeSocket[] = [];
    let lock: Promise<unknown> = Promise.resolve();
    room = new RelayRoom({
      storage: {
        get: async (k: string) => structuredClone(disk.get(k)),
        put: async (k: string, v: unknown) => {
          disk.set(k, structuredClone(v));
        },
        delete: async (k: string) => disk.delete(k),
        getAlarm: async () => null,
        setAlarm: async () => undefined,
      },
      blockConcurrencyWhile: <T>(run: () => Promise<T>) => {
        const next = lock.then(run);
        lock = next.catch(() => undefined);
        return next;
      },
      getWebSockets: () => sockets as unknown as [],
      acceptWebSocket: (s: unknown) => {
        sockets.push(s as EdgeSocket);
      },
      setWebSocketAutoResponse: () => undefined,
    } as never);
    rooms.set(handle, room);
  }
  return room;
}

const infoFile = process.argv[2];
const port = Number(process.env.PORT ?? 0) || 0;

const http = createServer(async (req, res) => {
  try {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const urlPath = req.url ?? '/';
    const handle = urlPath.split('/')[3] ?? '';
    const init: RequestInit = {
      method: req.method,
      headers: { 'content-type': 'application/json' },
    };
    if (chunks.length > 0) init.body = Buffer.concat(chunks);
    const answer = await roomFor(handle).fetch(new Request(`http://relay${urlPath}`, init));
    res.writeHead(answer.status, { 'content-type': 'application/json' });
    res.end(await answer.text());
  } catch (error) {
    res.writeHead(500, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: error instanceof Error ? error.message : String(error) }));
  }
});

const wss = new WebSocketServer({ server: http });
wss.on('connection', async (ws: any, req: any) => {
  const urlPath = String(req.url ?? '/');
  const room = roomFor(urlPath.split('/')[3] ?? '');
  const early: string[] = [];
  let edge: EdgeSocket | undefined;

  const take = (text: string) => {
    if (text === 'ping') {
      later(() => {
        if (ws.readyState === 1) ws.send('pong');
      });
      return;
    }
    later(() => {
      void room.webSocketMessage(edge as never, text);
    });
  };

  ws.on('message', (raw: Buffer) => {
    const text = String(raw);
    if (edge) take(text);
    else early.push(text);
  });

  const pairs: EdgeSocket[] = [];
  const PrevPair = (globalThis as Record<string, unknown>).WebSocketPair;
  (globalThis as Record<string, unknown>).WebSocketPair = class {
    0 = new EdgeSocket();
    1 = (() => {
      const s = new EdgeSocket();
      s.peer = (text: string) => {
        later(() => {
          if (ws.readyState === 1) ws.send(text);
        });
      };
      s.onclose = (code, reason) => ws.close(code ?? 1000, reason);
      pairs.push(s);
      return s;
    })();
  };
  const pending = room.fetch(
    new Request(`http://relay${urlPath}`, { headers: { Upgrade: 'websocket' } }),
  );
  (globalThis as Record<string, unknown>).WebSocketPair = PrevPair;
  await pending;
  edge = pairs[0];
  ws.on('close', () => {
    if (edge) void room.webSocketClose(edge as never);
  });
  for (const text of early) take(text);
});

http.listen(port, '127.0.0.1', () => {
  const actualPort = (http.address() as AddressInfo).port;
  const info = { pid: process.pid, port: actualPort, url: `ws://127.0.0.1:${actualPort}`, delayMs: DELAY_MS };
  if (infoFile) {
    mkdirSync(dirname(infoFile), { recursive: true });
    writeFileSync(infoFile, JSON.stringify(info, null, 2));
  }
  console.log(`RELAY ${info.url}`);
});

const shutdown = () => {
  wss.close();
  http.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 500).unref();
};
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
