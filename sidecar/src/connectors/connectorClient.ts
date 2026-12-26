import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { extractWWWAuthenticateParams } from '@modelcontextprotocol/sdk/client/auth.js';
import {
  StreamableHTTPClientTransport,
  StreamableHTTPError,
} from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import {
  CallToolResultSchema,
  ErrorCode,
  ListToolsResultSchema,
  McpError,
  type CallToolResult,
  type Tool,
} from '@modelcontextprotocol/sdk/types.js';

import { ConnectorFault } from './connectorFault.js';
import { isUnreachable, secureFetch, SignInNeeded } from './connectorSignIn.js';

const CONNECT_TIMEOUT_MS = 20_000;
const CALL_TIMEOUT_MS = 3 * 60_000;
const IDLE_CLOSE_MS = 5 * 60_000;
const MAX_TOOL_PAGES = 20;

/** What a request to the service carries, and how to get new access once it is refused. */
export interface ConnectorAccess {
  headers(): Promise<Record<string, string>>;
  /** Resolves once there is new access. `refused` is what the service just turned down. */
  renew?(refused: Record<string, string>): Promise<void>;
}

/** One service's MCP connection, opened by the first call and closed once it sits idle. */
export class ConnectorClient {
  private connection?: Promise<Client>;
  private idle?: ReturnType<typeof setTimeout>;
  private running = 0;

  constructor(
    private readonly label: string,
    private readonly url: string,
    private readonly access: ConnectorAccess,
  ) {}

  async listTools(): Promise<Tool[]> {
    return this.use(async (client) => {
      const tools: Tool[] = [];
      let cursor: string | undefined;
      for (let page = 0; page < MAX_TOOL_PAGES; page += 1) {
        const listed = await client.request(
          { method: 'tools/list', params: cursor ? { cursor } : {} },
          ListToolsResultSchema,
          { timeout: CONNECT_TIMEOUT_MS },
        );
        tools.push(...listed.tools);
        cursor = listed.nextCursor;
        if (!cursor) break;
      }
      return tools;
    });
  }

  async call(
    name: string,
    input: Record<string, unknown>,
    signal: AbortSignal,
  ): Promise<CallToolResult> {
    return this.use((client) =>
      client.request(
        { method: 'tools/call', params: { name, arguments: input } },
        CallToolResultSchema,
        { signal, timeout: CALL_TIMEOUT_MS },
      ),
    );
  }

  async close(): Promise<void> {
    clearTimeout(this.idle);
    const { connection } = this;
    this.connection = undefined;
    await connection?.then((client) => client.close()).catch(() => undefined);
  }

  private async use<T>(run: (client: Client) => Promise<T>): Promise<T> {
    clearTimeout(this.idle);
    this.running += 1;
    try {
      const { connection = this.open() } = this;
      try {
        return await run(await connection);
      } catch (error) {
        // The service forgot this session and did nothing with the request.
        if (!(error instanceof StreamableHTTPError) || error.code !== 404) throw error;
        if (this.connection === connection) await this.close();
        return await run(await (this.connection ?? this.open()));
      }
    } finally {
      this.running -= 1;
      if (this.running === 0) {
        this.idle = setTimeout(() => void this.close(), IDLE_CLOSE_MS);
        this.idle.unref();
      }
    }
  }

  private open(): Promise<Client> {
    const connection = this.connect();
    this.connection = connection;
    const forget = () => {
      if (this.connection === connection) this.connection = undefined;
    };
    connection.then((client) => {
      client.onclose = forget;
    }, forget);
    return connection;
  }

  private async connect(): Promise<Client> {
    const client = new Client({ name: 'droidex', title: 'DROIDEX', version: '1.0.0' });
    const transport = new StreamableHTTPClientTransport(new URL(this.url), {
      fetch: (url, init) => this.fetch(url, init),
    });
    try {
      await client.connect(transport, { timeout: CONNECT_TIMEOUT_MS });
    } catch (error) {
      await client.close().catch(() => undefined);
      throw error;
    }
    return client;
  }

  private async fetch(url: string | URL, init?: RequestInit): Promise<Response> {
    const send = async () => {
      const added = await this.access.headers();
      const headers = new Headers(init?.headers);
      for (const [name, value] of Object.entries(added)) headers.set(name, value);
      return { added, response: await secureFetch(url, { ...init, headers }) };
    };
    let { added, response } = await send();
    if (response.status === 401 && this.access.renew) {
      await response.body?.cancel();
      await this.access.renew(added);
      ({ added, response } = await send());
    }
    if (response.status === 401) {
      await response.body?.cancel();
      const { resourceMetadataUrl, scope } = extractWWWAuthenticateParams(response);
      throw new SignInNeeded(this.label, {
        ...(resourceMetadataUrl ? { resourceMetadataUrl: resourceMetadataUrl.href } : {}),
        ...(scope ? { scope } : {}),
      });
    }
    return response;
  }
}

const UNANSWERED = new Set<number>([ErrorCode.ConnectionClosed, ErrorCode.RequestTimeout]);

/** The service is up and turned down this one request, such as for its arguments. */
export const isRefusedRequest = (error: unknown): boolean =>
  error instanceof McpError && !UNANSWERED.has(error.code);

const REFUSALS: Partial<Record<number, string>> = {
  [ErrorCode.InvalidParams]: 'did not accept these arguments',
  [ErrorCode.MethodNotFound]: 'does not offer this any more',
  [ErrorCode.RequestTimeout]: 'did not answer in time',
  [ErrorCode.ConnectionClosed]: 'closed the connection',
};

/** Why the service could not be used, never in its own words. */
export function connectorProblem(label: string, error: unknown): string {
  if (error instanceof ConnectorFault)
    return error.message.includes(label) ? error.message : `${label}: ${error.message}`;
  if (error instanceof StreamableHTTPError) {
    const { code = 0 } = error;
    if (code >= 300 && code < 400)
      return `${label} sends DROIDEX on to another address, which it does not follow. Connect the address it moved to.`;
    if (code === 403) return `${label} does not allow this with the access it was given.`;
    if (code === 404 || code === 405) return `There is no MCP server at ${label}’s address.`;
    return `${label} answered with an error${code > 0 ? ` (${String(code)})` : ''}. Try again later.`;
  }
  if (error instanceof McpError)
    return `${label} ${REFUSALS[error.code] ?? 'turned this request down'}.`;
  if (isUnreachable(error))
    return `${label} could not be reached. Check the connection and try again.`;
  return `${label} gave an answer DROIDEX could not read.`;
}
