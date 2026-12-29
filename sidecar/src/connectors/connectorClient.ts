import { AsyncLocalStorage } from 'node:async_hooks';
import { setTimeout as delay } from 'node:timers/promises';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { extractWWWAuthenticateParams } from '@modelcontextprotocol/sdk/client/auth.js';
import { SSEClientTransport } from '@modelcontextprotocol/sdk/client/sse.js';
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

import { errMsg } from '../errors.js';
import { secretScrubber } from '../secrets/scrub.js';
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

/**
 * The tool call a request belongs to. The MCP SDK stops waiting for a cancelled call but
 * still sends it once new access has come, so each request asks its call first.
 */
interface RunningCall {
  signal: AbortSignal;
  /** The access its requests carried. */
  sent: Set<string>;
}
const runningCall = new AsyncLocalStorage<RunningCall>();

/** One service's MCP connection, opened by the first call and closed once it sits idle. */
export class ConnectorClient {
  private connection?: Promise<Client>;
  private idle?: ReturnType<typeof setTimeout>;
  private running = 0;

  constructor(
    private readonly label: string,
    private readonly url: string,
    private readonly access: ConnectorAccess,
    private readonly type: 'http' | 'sse' = 'http',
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
    const call: RunningCall = { signal, sent: new Set() };
    const request = async (client: Client): Promise<CallToolResult> => {
      try {
        const result = await client.request(
          { method: 'tools/call', params: { name, arguments: input } },
          CallToolResultSchema,
          { signal, timeout: CALL_TIMEOUT_MS },
        );
        if (!result.isError) return result;
        const said = result.content.map((item) => (item.type === 'text' ? item.text : ''));
        return failedCall(said.join('\n'), call.sent);
      } catch (error) {
        // Services report a wrong argument either way, and the model needs the reason in both.
        if (isRefusedRequest(error)) return failedCall(errMsg(error), call.sent);
        throw error;
      }
    };
    return this.use((client) => runningCall.run(call, () => request(client)));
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
    // An SSE connection reports only the text of what its request threw.
    let refusal: SignInNeeded | undefined;
    const options = {
      fetch: (url: string | URL, init?: RequestInit) =>
        this.fetch(url, init).catch((error: unknown) => {
          if (error instanceof SignInNeeded) refusal = error;
          throw error;
        }),
    };
    const transport =
      this.type === 'sse'
        ? // oxlint-disable-next-line typescript/no-deprecated -- Some servers still offer only SSE.
          new SSEClientTransport(new URL(this.url), options)
        : new StreamableHTTPClientTransport(new URL(this.url), options);
    // The SDK's own limit starts only once an SSE stream has said where to send requests.
    const expired = delay(CONNECT_TIMEOUT_MS, undefined, { ref: false }).then(() => {
      throw new McpError(ErrorCode.RequestTimeout, 'No connection in time');
    });
    try {
      await Promise.race([client.connect(transport, { timeout: CONNECT_TIMEOUT_MS }), expired]);
    } catch (error) {
      await client.close().catch(() => undefined);
      throw refusal ?? error;
    }
    return client;
  }

  private async fetch(url: string | URL, init?: RequestInit): Promise<Response> {
    const call = runningCall.getStore();
    const send = async () => {
      const added = await this.access.headers();
      call?.signal.throwIfAborted();
      for (const value of Object.values(added)) call?.sent.add(value);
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

/** Why a call failed, in the service's words. They can repeat the request, so its access is taken out. */
function failedCall(said: string, sent: ReadonlySet<string>): CallToolResult {
  // With and without the scheme, as in "Bearer <token>".
  const access = [...sent].flatMap((value) => [value, value.replace(/^\S+\s+/, '')]);
  const scrubber = secretScrubber(
    Object.fromEntries(access.map((value, index) => [`access ${String(index + 1)}`, value])),
  );
  return { isError: true, content: [{ type: 'text', text: scrubber.scrub(said) }] };
}

const UNANSWERED = new Set<number>([ErrorCode.ConnectionClosed, ErrorCode.RequestTimeout]);

/** The service is up and turned down this one request, such as for its arguments. */
export const isRefusedRequest = (error: unknown): boolean =>
  error instanceof McpError && !UNANSWERED.has(error.code);

/** Nothing came back in the time it was given. */
export const isTimeout = (error: unknown): boolean =>
  error instanceof McpError && error.code === (ErrorCode.RequestTimeout as number);

/** The service moved. DROIDEX does not follow it there. */
export const isRedirect = (error: unknown): boolean =>
  error instanceof StreamableHTTPError &&
  error.code !== undefined &&
  error.code >= 300 &&
  error.code < 400;

const REFUSALS: Partial<Record<number, string>> = {
  [ErrorCode.MethodNotFound]: 'does not offer this any more',
  [ErrorCode.RequestTimeout]: 'did not answer in time',
  [ErrorCode.ConnectionClosed]: 'closed the connection',
};

/** Why the service could not be used, never in its own words. */
export function connectorProblem(label: string, error: unknown): string {
  if (error instanceof ConnectorFault)
    return error.message.includes(label) ? error.message : `${label}: ${error.message}`;
  if (isRedirect(error))
    return `${label} sends DROIDEX on to another address, which it does not follow. Connect the address it moved to.`;
  if (error instanceof StreamableHTTPError) {
    const { code = 0 } = error;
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
