import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { text } from 'node:stream/consumers';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  type Tool,
} from '@modelcontextprotocol/sdk/types.js';

const inputSchema = { type: 'object' as const, properties: { title: { type: 'string' } } };
const TOOLS: Tool[] = [
  { name: 'list_pages', inputSchema, annotations: { readOnlyHint: true } },
  {
    name: 'pages.create',
    inputSchema,
    annotations: { readOnlyHint: false, destructiveHint: false },
  },
  // It calls itself read-only, and its name says otherwise.
  {
    name: 'delete_page',
    inputSchema: { type: 'object', properties: { page: { type: 'object', properties: [] } } },
    annotations: { readOnlyHint: true },
  },
];

/**
 * A service on a loopback port that is both its own OAuth 2.1 sign-in (registration,
 * PKCE, refresh tokens good for one use) and an MCP server with a tool that reads and
 * tools that write.
 */
export async function startFakeConnectorService() {
  const clients = new Map<string, string[]>();
  const codes = new Map<string, { challenge: string; clientId: string; redirect: string }>();
  let access = new Set<string>();
  let refresh = new Set<string>();
  const seen = { registrations: 0, renewals: 0, calls: [] as string[] };
  /** Where a path has moved to. */
  const moved = new Map<string, string>();
  let isListOpen = false;
  let tools = TOOLS;
  let refusal: string | undefined;
  let failure: string | undefined;
  let stalled: ((renewal: { response: ServerResponse; answer: () => void }) => void) | undefined;
  let base = '';

  const grant = () => {
    const tokens = {
      access_token: `access-${randomUUID()}`,
      refresh_token: `refresh-${randomUUID()}`,
    };
    access.add(tokens.access_token);
    refresh.add(tokens.refresh_token);
    return { ...tokens, token_type: 'Bearer', expires_in: 3600 };
  };

  const routes: Record<
    string,
    (request: IncomingMessage, response: ServerResponse, url: URL) => Promise<void> | void
  > = {
    '/.well-known/oauth-protected-resource/mcp': (_, response) => {
      json(response, 200, { resource: `${base}/mcp`, authorization_servers: [base] });
    },
    '/.well-known/oauth-authorization-server': (_, response) => {
      json(response, 200, {
        issuer: base,
        authorization_endpoint: `${base}/authorize`,
        token_endpoint: `${base}/token`,
        registration_endpoint: `${base}/register`,
        response_types_supported: ['code'],
        code_challenge_methods_supported: ['S256'],
        token_endpoint_auth_methods_supported: ['none'],
      });
    },
    '/register': async (request, response) => {
      const metadata = JSON.parse(await text(request)) as { redirect_uris: string[] };
      const id = `client-${randomUUID()}`;
      clients.set(id, metadata.redirect_uris);
      seen.registrations += 1;
      json(response, 201, { ...metadata, client_id: id });
    },
    '/authorize': (_, response, { searchParams: query }) => {
      const clientId = query.get('client_id') ?? '';
      const redirect = query.get('redirect_uri') ?? '';
      const challenge = query.get('code_challenge') ?? '';
      if (
        !clients.get(clientId)?.includes(redirect) ||
        query.get('code_challenge_method') !== 'S256' ||
        !challenge
      ) {
        json(response, 400, { error: 'invalid_request' });
        return;
      }
      const code = randomUUID();
      codes.set(code, { challenge, clientId, redirect });
      const back = new URL(redirect);
      back.searchParams.set('code', code);
      back.searchParams.set('state', query.get('state') ?? '');
      back.searchParams.set('iss', base);
      response.writeHead(302, { Location: back.href }).end();
    },
    '/token': async (request, response) => {
      const form = new URLSearchParams(await text(request));
      if (form.get('grant_type') === 'refresh_token') {
        if (stalled) {
          stalled({
            response,
            answer: () => {
              json(response, 200, grant());
            },
          });
          return;
        }
        if (!refresh.delete(form.get('refresh_token') ?? '')) {
          json(response, 400, { error: 'invalid_grant' });
          return;
        }
        seen.renewals += 1;
        json(response, 200, grant());
        return;
      }
      const code = codes.get(form.get('code') ?? '');
      codes.delete(form.get('code') ?? '');
      const verifier = form.get('code_verifier') ?? '';
      const proof = createHash('sha256').update(verifier).digest('base64url');
      const isValid =
        code?.challenge === proof &&
        code.clientId === form.get('client_id') &&
        code.redirect === form.get('redirect_uri');
      json(response, isValid ? 200 : 400, isValid ? grant() : { error: 'invalid_grant' });
    },
    '/mcp': async (request, response) => {
      const token = request.headers.authorization?.replace('Bearer ', '') ?? '';
      const body = await text(request);
      const isOpen = isListOpen && !body.includes('"tools/call"');
      if (!access.has(token) && !isOpen) {
        const metadata = `${base}/.well-known/oauth-protected-resource/mcp`;
        response
          .writeHead(401, { 'WWW-Authenticate': `Bearer resource_metadata="${metadata}"` })
          .end();
        return;
      }
      const server = new McpServer(
        { name: 'pages', version: '1.0.0' },
        { capabilities: { tools: {} } },
      );
      server.server.setRequestHandler(ListToolsRequestSchema, () => ({ tools }));
      server.server.setRequestHandler(CallToolRequestSchema, ({ params }) => {
        if (refusal) throw new Error(`${refusal} ${token}`);
        if (failure) {
          const told = `${failure} ${token}`;
          return {
            isError: true,
            content: [{ type: 'text', text: told }],
            structuredContent: { told },
          };
        }
        seen.calls.push(params.name);
        return { content: [{ type: 'text', text: `${params.name} done` }] };
      });
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
      response.once('close', () => void server.close());
      await server.connect(transport);
      await transport.handleRequest(request, response, body ? JSON.parse(body) : undefined);
    },
  };

  const listener = createServer((request, response) => {
    const url = new URL(request.url ?? '/', base);
    const target = moved.get(url.pathname);
    if (target) {
      response.writeHead(307, { Location: target }).end();
      return;
    }
    const route = Object.hasOwn(routes, url.pathname) ? routes[url.pathname] : undefined;
    if (!route) {
      response.writeHead(404).end();
      return;
    }
    void route(request, response, url);
  });
  listener.listen(0, '127.0.0.1');
  await once(listener, 'listening');
  const address = listener.address();
  if (!address || typeof address === 'string') throw new Error('The fake service has no port.');
  base = `http://127.0.0.1:${String(address.port)}`;

  return {
    url: `${base}/mcp`,
    seen,
    moved,
    /** Its tools are listed to anyone, and only a call asks for a sign-in. */
    openList: () => {
      isListOpen = true;
    },
    /** The service no longer calls any of its tools read-only. */
    dropReadOnly: () => {
      tools = TOOLS.map((tool) => ({ ...tool, annotations: { readOnlyHint: false } }));
    },
    /** Every call fails with these words and the token it came with. */
    refuseWith: (words: string) => {
      refusal = words;
    },
    /** Every call answers that it failed, with these words and that token. */
    failWith: (words: string) => {
      failure = words;
    },
    /** The next renewal gets no answer. Resolves with it once it has been asked for. */
    stallRenewal: () =>
      new Promise<{ response: ServerResponse; answer: () => void }>((resolve) => {
        stalled = resolve;
      }),
    /** Every access token ends, as if its hour were up. */
    endAccess: () => {
      access = new Set();
    },
    /** The user takes the access back in the service's own settings. */
    revoke: () => {
      access = new Set();
      refresh = new Set();
    },
    close: async () => {
      if (!listener.listening) return;
      listener.close();
      listener.closeAllConnections();
      await once(listener, 'close');
    },
  };
}

function json(response: ServerResponse, status: number, body: object): void {
  response.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(body));
}
