// Runs the real relay (relay/src) under plain Node, for links on one machine.
// DELAY_MS holds every message that long on its way in and again on its way out.
// SIGUSR2 cuts every line, as a network failure would. Its log names every request.
import { createServer } from 'node:http';
import WebSocket, { WebSocketServer } from 'ws';
import { RelayRoom } from '../../../../relay/src/room.js';
import type { Environment, ObjectState, RelaySocket } from '../../../../relay/src/runtime.js';
import worker from '../../../../relay/src/worker.js';
import { rawText } from '../../remote/relayConnection.js';

const DELAY_MS = Number(process.env.DELAY_MS ?? 0);
const later = (run: () => void) => {
  if (DELAY_MS > 0) setTimeout(run, DELAY_MS);
  else run();
};

/** The room's end of one WebSocket, before and after the real one is there. */
class RoomSocket implements RelaySocket {
  readyState = 1;
  private attachment: unknown;
  private line: WebSocket | undefined;
  private early: string[] = [];

  connect(line: WebSocket): void {
    this.line = line;
    for (const text of this.early.splice(0)) this.send(text);
  }
  send(text: string): void {
    const { line } = this;
    if (!line) this.early.push(text);
    else
      later(() => {
        if (line.readyState === WebSocket.OPEN) line.send(text);
      });
  }
  close(code?: number, reason?: string): void {
    this.readyState = 3;
    later(() => this.line?.close(code, reason));
  }
  serializeAttachment(value: unknown): void {
    this.attachment = structuredClone(value);
  }
  deserializeAttachment(): unknown {
    return this.attachment;
  }
}

const PlainResponse = globalThis.Response;
// Node refuses to make a Response with status 101, and it has no WebSocketPair.
Object.assign(globalThis, {
  WebSocketPair: class {
    0 = new RoomSocket();
    1 = this[0];
  },
  // The relay only hands this back to Cloudflare. Here `ping` is answered below.
  WebSocketRequestResponsePair: Object,
  Response: class extends PlainResponse {
    readonly webSocket: unknown;
    constructor(body?: BodyInit | null, init?: ResponseInit & { webSocket?: unknown }) {
      super(body, init?.status === 101 ? {} : init);
      this.webSocket = init?.webSocket;
    }
    override get status(): number {
      return this.webSocket ? 101 : super.status;
    }
  },
});

function createRoom(): RelayRoom {
  const disk = new Map<string, unknown>();
  let turn: Promise<unknown> = Promise.resolve();
  const state: ObjectState = {
    storage: {
      get<T>(key: string) {
        return Promise.resolve(structuredClone(disk.get(key)) as T | undefined);
      },
      put: (key, value) => Promise.resolve(void disk.set(key, structuredClone(value))),
      delete: (key) => Promise.resolve(disk.delete(key)),
      getAlarm: () => Promise.resolve(null),
      setAlarm: () => Promise.resolve(),
    },
    blockConcurrencyWhile(run) {
      const result = turn.then(run);
      turn = result.catch(() => undefined);
      return result;
    },
    getWebSockets: () => [],
    acceptWebSocket: () => undefined,
    setWebSocketAutoResponse: () => undefined,
  };
  return new RelayRoom(state);
}

const rooms = new Map<string, RelayRoom>();
function roomFor(handle: string): RelayRoom {
  const room = rooms.get(handle) ?? createRoom();
  rooms.set(handle, room);
  return room;
}
const unlimited = { limit: () => Promise.resolve({ success: true }) };
const environment: Environment = {
  ROOMS: { idFromName: (name) => name, get: (handle) => roomFor(String(handle)) },
  CONNECTION_LIMIT: unlimited,
  PROFILE_READ_LIMIT: unlimited,
  WEB_ORIGIN: 'http://localhost',
};
const ask = (path: string | undefined, init: RequestInit) => {
  console.log(path);
  return worker.fetch(new Request(`http://relay${path ?? '/'}`, init), environment);
};

const server = createServer((request, response) => {
  const chunks: Buffer[] = [];
  request.on('data', (chunk: Buffer) => chunks.push(chunk));
  request.on('end', () => {
    const body = chunks.length > 0 ? Buffer.concat(chunks) : null;
    void ask(request.url, {
      method: request.method,
      headers: { 'content-type': 'application/json' },
      body,
    }).then(async (answer) => {
      response.writeHead(answer.status, { 'content-type': 'application/json' });
      response.end(await answer.text());
    });
  });
});

const sockets = new WebSocketServer({ server });
sockets.on('connection', (line, request) => {
  const room = roomFor(request.url?.split('/')[3] ?? '');
  const opened = ask(request.url, { headers: { Upgrade: 'websocket' } }).then((answer) => {
    const socket: unknown = Reflect.get(answer, 'webSocket');
    if (!(socket instanceof RoomSocket)) throw new Error('The relay refused this socket');
    socket.connect(line);
    return socket;
  });
  opened.catch(() => {
    line.close();
  });
  line.on('message', (raw) => {
    const text = rawText(raw);
    later(() => {
      if (text === 'ping')
        later(() => {
          line.send('pong');
        });
      else void opened.then((socket) => room.webSocketMessage(socket, text));
    });
  });
  line.on('close', () => {
    void opened.then((socket) => {
      socket.readyState = 3;
      room.webSocketClose(socket);
    });
  });
});

process.on('SIGUSR2', () => {
  for (const line of sockets.clients) line.terminate();
});
server.listen(0, '127.0.0.1', () => {
  const address = server.address();
  if (address && typeof address === 'object') process.send?.({ port: address.port });
});
