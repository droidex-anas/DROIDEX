import { once } from 'node:events';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';

import type { DroidTool } from '@factory/droid-sdk/node';
import {
  OUTSIDE_CHATS_SERVER,
  OUTSIDE_SECRETS_SERVER,
  type OutsideAgent,
  type OutsideChatAccess,
  type OutsideClient,
  type ServerEvent,
} from '@droidex/protocol';
import { rawArgsServer } from '../mcpToolUtils.js';
import { noChatAccess, type OutsideCaller } from '../sidebar/sessionCaller.js';
import { OutsideCards } from './outsideCards.js';
import { outsideRunInput } from './secretRunner.js';
import type { DesktopSecretsChannel } from './secretsChannel.js';
import { secretToolsFor, type SecretScope } from './secretTools.js';

// The secret tools for agents outside DROIDEX: a Claude Code or Codex CLI in
// the user's own terminal, connected in Settings → Passwords & keys. It listens
// on loopback, on the port main saved, only while main says a client exists.
// /mcp serves the secret tools; /sessions serves the ordinary session tools,
// acting as that agent, and nothing else.
//
// Every request must carry a client's token, which main checks. A web page
// cannot call it: any request with an Origin header is refused, and so is a
// Host other than the loopback address itself, which stops DNS rebinding.

const MAX_BODY_BYTES = 64 * 1024;

export function startOutsideEndpoint(
  channel: DesktopSecretsChannel,
  emit: (event: ServerEvent) => void,
  sessionTools: (caller: OutsideCaller) => Promise<DroidTool[]>,
) {
  const cards = new OutsideCards(emit);
  // A revoked id stays revoked even if an earlier access update arrives late.
  const chatAccess = new Map<string, OutsideChatAccess | 'revoked'>();
  let server: Server | null = null;
  let port: number | null = null;
  // Changes apply one at a time, so a close never races the next listen.
  let changes = Promise.resolve();

  function listen(next: number | null) {
    changes = changes.then(async () => {
      if (next === port && (server || next === null)) return;
      await stop();
      if (next === null) return;
      port = next;
      const listener = createServer((request, response) => {
        void serve(request, response, next);
      });
      // Agents connect one call at a time; this bounds what anything else can hold open.
      listener.maxConnections = 32;
      try {
        listener.listen(next, '127.0.0.1');
        await once(listener, 'listening');
        // An accept failure, such as running out of file descriptors, must not end the sidecar.
        listener.on('error', (error) => {
          console.error(`Outside secrets endpoint: ${error.message}`);
        });
        server = listener;
        void report(undefined);
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        void report(
          code === 'EADDRINUSE'
            ? `Another program is using port ${String(next)}.`
            : `Could not listen on port ${String(next)}.`,
        );
      }
    });
  }

  async function stop() {
    port = null;
    cards.closeAll();
    const listener = server;
    server = null;
    if (!listener) return;
    listener.closeAllConnections();
    listener.close();
    await once(listener, 'close');
  }

  function report(error: string | undefined) {
    return channel
      .request({ kind: 'outside-status', ...(error ? { error } : {}) })
      .catch(() => undefined);
  }

  async function serve(request: IncomingMessage, response: ServerResponse, bound: number) {
    if (
      request.headers.origin !== undefined ||
      request.headers.host !== `127.0.0.1:${String(bound)}`
    ) {
      refuse(response, 403);
      return;
    }
    if (request.url !== '/mcp' && request.url !== '/sessions') {
      refuse(response, 404);
      return;
    }
    if (request.method !== 'POST') {
      refuse(response, 405);
      return;
    }

    // The caller hanging up ends its wait, not the card: the next identical
    // call takes the card up again. Watched from here, so a caller gone
    // before its call starts never opens one.
    const call = new AbortController();
    response.on('close', () => {
      call.abort(new Error('The agent stopped waiting.'));
    });

    let agent: OutsideClient | null;
    try {
      const token = bearer(request.headers.authorization);
      agent = token ? (await channel.request({ kind: 'identify-client', token })).client : null;
    } catch {
      refuse(response, 503);
      return;
    }
    if (!agent || chatAccess.get(agent.id) === 'revoked') {
      refuse(response, 401, { 'www-authenticate': 'Bearer' });
      return;
    }
    // Kept before anything else is awaited, so a revocation main sends next lands after it.
    chatAccess.set(agent.id, agent.chatAccess);

    let body: unknown;
    try {
      body = await readBody(request);
    } catch {
      refuse(response, 400);
      return;
    }

    let mcp: McpServer;
    try {
      mcp =
        request.url === '/sessions'
          ? await chatServer(agent)
          : toolServer({ id: agent.id, name: agent.name }, call.signal);
    } catch {
      refuse(response, 503);
      return;
    }
    if (call.signal.aborted) return;
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    call.signal.addEventListener('abort', () => {
      void transport.close();
      void mcp.close();
    });
    try {
      await mcp.connect(transport);
      await transport.handleRequest(request, response, body);
    } catch {
      refuse(response, 500);
    }
  }

  // Without chat access every tool is listed, so the agent can learn why, and
  // every call is refused. Work a call left waiting reads the access again
  // before it reaches a chat.
  function chatCap(clientId: string) {
    const access = chatAccess.get(clientId);
    return access === 'none' || access === 'revoked' ? undefined : access;
  }
  async function chatServer(client: OutsideClient) {
    const caller: OutsideCaller = {
      clientId: client.id,
      name: client.name,
      cap: () => chatCap(client.id),
    };
    const tools = (await sessionTools(caller)).map(
      (tool): DroidTool => ({
        ...tool,
        handler: (input) =>
          caller.cap()
            ? tool.handler(input)
            : Promise.resolve({
                isError: true,
                content: [{ type: 'text', text: noChatAccess(caller) }],
              }),
      }),
    );
    return rawArgsServer(
      { name: OUTSIDE_CHATS_SERVER, version: '1.0.0' },
      () => tools,
      (toolName) => `No DROIDEX chat tool is named ${toolName}.`,
    );
  }

  function toolServer(agent: OutsideAgent, callSignal: AbortSignal) {
    const scope: SecretScope = {
      owner: { clientId: agent.id },
      openCard: (key) => cards.open(agent, key),
      findCard: (key) => cards.find(agent, key),
      runFolder: (input) => input.cwd ?? '',
      showRequest: (request) => {
        cards.show({ kind: 'request', agent, ...request });
      },
      showRun: (run) => {
        cards.show({ kind: 'run', agent, ...run });
      },
      showConnection: (connection) => {
        cards.show({ kind: 'connection', agent, ...connection });
      },
      callSignal,
    };
    const mcp = new McpServer({ name: OUTSIDE_SECRETS_SERVER, version: '1.0.0' });
    for (const entry of secretToolsFor(() => scope, channel, outsideRunInput)) {
      mcp.registerTool(
        entry.name,
        { description: entry.description, inputSchema: entry.inputSchema ?? {} },
        async (input: Record<string, unknown>) => {
          const result = await entry.handler(input);
          return typeof result === 'string'
            ? { content: [{ type: 'text', text: result }] }
            : result;
        },
      );
    }
    return mcp;
  }

  let closed = false;
  channel.onOutsideChange((change) => {
    if (change.type === 'revoked') {
      chatAccess.set(change.clientId, 'revoked');
      cards.revoke(change.clientId);
    } else if (change.type === 'chat-access') {
      if (chatAccess.get(change.clientId) !== 'revoked')
        chatAccess.set(change.clientId, change.chatAccess);
    } else if (!closed) listen(change.port);
  });
  // Main pushes persisted access before acknowledging the subscription.
  let ready = false;
  channel.request({ kind: 'outside-watch' }).then(
    () => {
      ready = true;
    },
    () => {
      // Without main, persisted watches must stay dormant, not lose their owner.
    },
  );

  return {
    chatCap: (clientId: string) => (ready ? chatCap(clientId) : ('pending' as const)),
    close: () => {
      closed = true;
      listen(null);
      return changes;
    },
  };
}

function bearer(header: string | undefined): string | undefined {
  const match = /^Bearer ([\w-]{20,200})$/.exec(header ?? '');
  return match?.[1];
}

async function readBody(request: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    const bytes = Buffer.from(chunk as Uint8Array);
    size += bytes.length;
    if (size > MAX_BODY_BYTES) throw new Error('Too large.');
    chunks.push(bytes);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

function refuse(response: ServerResponse, status: number, headers: Record<string, string> = {}) {
  if (!response.headersSent) response.writeHead(status, headers).end();
}
