import { randomBytes } from 'node:crypto';
import { EventEmitter, once } from 'node:events';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { SdkMcpServer, type DroidTool } from '@factory/droid-sdk/node';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { zodToJsonSchema } from 'zod-to-json-schema';
import { autonomySchema, reasoningEffortSchema } from '@droidex/protocol/wire';
import { errMsg } from './errors.js';

type ToolContent =
  | { type: 'text'; text: string }
  | { type: 'image'; data: string; mimeType: string };
export type ToolHandlerResult = string | { content: ToolContent[]; isError?: boolean };
/** A tool whose service wrote its schema, and one that can be told its caller has gone. */
export interface ServedTool extends DroidTool {
  /** Used as it is; the tool's own service checks the arguments. */
  jsonSchema?: Record<string, unknown>;
  handler: (
    input: Record<string, unknown>,
    signal?: AbortSignal,
  ) => ReturnType<DroidTool['handler']>;
}
/** Why there is no such tool, or a whole answer when asking for it is no failure. */
type UnknownToolAnswer = string | { content: ToolContent[] };

// Claude Code hides a tool's description until the model looks the tool up. One
// that nobody asks for by name is never looked up.
const LOADED_UP_FRONT = new Set(['task_suggest']);

/** How long a changed tool list waits for a client that may never read it again. */
const LIST_READ_TIMEOUT_MS = 3_000;
const LIST_NOT_READ =
  'The harness has not read the new tool list yet. If these tools are missing from your next step, tell the user they did not load.';

export const reasoningSchema = reasoningEffortSchema;
export { autonomySchema };

export function safeTool<T, R = ToolHandlerResult>(
  handler: (input: T, signal?: AbortSignal) => Promise<R> | R,
): (input: T, signal?: AbortSignal) => Promise<R | ToolHandlerResult> {
  return async (input, signal) => {
    try {
      return await handler(input, signal);
    } catch (err) {
      return {
        isError: true,
        content: [{ type: 'text', text: jsonResult({ ok: false, error: errMsg(err) }) }],
      };
    }
  };
}

export function jsonResult(value: unknown): string {
  return JSON.stringify(value, null, 2);
}

export function toolInputFailure(error: z.ZodError, input: unknown): string {
  const issue = error.issues[0];
  const field = issue.path.join('.') || 'input';
  if (issue.code === 'unrecognized_keys') return `${issue.keys[0]}: omit this field.`;
  if (issue.code === 'too_big' && issue.type === 'string') {
    const max = Number(issue.maximum).toLocaleString('en-US');
    let value = input;
    for (const key of issue.path) {
      if (!value || typeof value !== 'object') break;
      value = Object.getOwnPropertyDescriptor(value, key)?.value;
    }
    if (typeof value === 'string')
      return `${field}: ${value.length.toLocaleString('en-US')} characters; the limit is ${max}.`;
  }
  return `${field}: ${issue.message}`;
}

export function sessionTool<S extends z.ZodRawShape, C>(
  name: string,
  description: string,
  schema: z.ZodObject<S>,
  handler:
    | ((input: z.infer<z.ZodObject<S>>, signal?: AbortSignal) => Promise<object>)
    | {
        caller: () => C;
        run: (caller: C, input: z.infer<z.ZodObject<S>>, signal?: AbortSignal) => Promise<object>;
      },
): ServedTool {
  // SDK tool() strips unknown inputs instead of refusing them.
  return {
    name,
    description,
    inputSchema: schema.shape,
    async handler(raw, signal) {
      try {
        const parse = () => schema.strict().parse(raw);
        const result =
          typeof handler === 'function'
            ? await handler(parse(), signal)
            : await handler.run(handler.caller(), parse(), signal);
        return { content: [{ type: 'text', text: JSON.stringify(result) }] };
      } catch (error) {
        const text = error instanceof z.ZodError ? toolInputFailure(error, raw) : errMsg(error);
        return { isError: true, content: [{ type: 'text', text }] };
      }
    },
  };
}
/**
 * An MCP server for one request that lists these tools and hands each call's
 * raw arguments to its handler, which owns their validation. A call that changes
 * the list tells the client to read it again.
 */
export function rawArgsServer(
  info: { name: string; version: string },
  listTools: () => readonly ServedTool[],
  refuseUnknown: (toolName: string) => UnknownToolAnswer,
  { instructions, nextAnswer }: { instructions?: string; nextAnswer?: () => Promise<boolean> } = {},
): McpServer {
  const server = new McpServer(info, {
    capabilities: { tools: { listChanged: true } },
    instructions,
  });
  server.server.setRequestHandler(ListToolsRequestSchema, () => ({
    tools: listTools().map(({ name, description, inputSchema, jsonSchema, annotations }) => ({
      name,
      description,
      ...(annotations && { annotations }),
      inputSchema:
        jsonSchema ??
        zodToJsonSchema(z.object(inputSchema ?? {}).strict(), { $refStrategy: 'none' }),
      ...(LOADED_UP_FRONT.has(name) && { _meta: { 'anthropic/alwaysLoad': true } }),
    })),
  }));
  server.server.setRequestHandler(
    CallToolRequestSchema,
    async ({ params }, { sendNotification, signal }) => {
      const tools = listTools();
      const entry = tools.find((tool) => tool.name === params.name);
      if (!entry) {
        const refusal = refuseUnknown(params.name);
        return typeof refusal === 'string'
          ? { isError: true, content: [{ type: 'text', text: refusal }] }
          : refusal;
      }
      const result = await entry.handler(params.arguments ?? {}, signal);
      if (listTools() !== tools) {
        // The model steps on this call's result, so the new list has to land first.
        const listRead = nextAnswer?.();
        await sendNotification({ method: 'notifications/tools/list_changed' });
        if ((await listRead) === false && typeof result === 'string')
          return { content: [{ type: 'text', text: `${result}\n${LIST_NOT_READ}` }] };
      }
      return typeof result === 'string' ? { content: [{ type: 'text', text: result }] } : result;
    },
  );
  return server;
}

/**
 * The SDK server's dispatch parses each call with z.object(shape), which strips
 * unknown fields instead of refusing them, so a strict-parsing handler never
 * sees what the caller sent. This server keeps the same tool definitions and
 * listener shape, but serves the calls itself: the advertised schema stays a
 * bound, and the handler owns validation of the raw arguments.
 */
export class RawArgsMcpServer extends SdkMcpServer {
  private readonly path = `/mcp/${randomBytes(16).toString('hex')}`;
  private readonly authorization = `Bearer ${randomBytes(32).toString('hex')}`;
  private readonly refuseUnknown: (toolName: string) => UnknownToolAnswer;
  private readonly instructions?: string;
  private readonly requests = new EventEmitter();
  private listener?: ReturnType<typeof createServer>;
  private endpoint: SdkMcpServer['config'] = null;

  constructor(
    {
      instructions,
      ...options
    }: { name: string; version?: string; tools: DroidTool[]; instructions?: string },
    refuseUnknown: (toolName: string) => UnknownToolAnswer,
  ) {
    super(options);
    this.instructions = instructions;
    this.refuseUnknown = refuseUnknown;
  }

  protected listTools(): readonly ServedTool[] {
    return this.tools;
  }

  override get config() {
    return this.endpoint;
  }

  override async start() {
    if (this.endpoint) return this.endpoint;
    if (this.listener) throw new Error('MCP listener is already starting.');
    const listener = createServer((request, response) => {
      void this.serve(request, response);
    });
    this.listener = listener;
    listener.listen(0, '127.0.0.1');
    const closed = new AbortController();
    listener.once('close', () => {
      closed.abort();
    });
    await once(listener, 'listening', { signal: closed.signal });
    const address = listener.address();
    if (this.listener !== listener || !address || typeof address === 'string')
      throw new Error('MCP listener is unavailable.');
    this.endpoint = {
      type: 'http',
      name: this.name,
      url: `http://127.0.0.1:${String(address.port)}${this.path}`,
      headers: [{ name: 'Authorization', value: this.authorization }],
      oauth: false,
    };
    return this.endpoint;
  }

  override async close() {
    const listener = this.listener;
    this.listener = undefined;
    this.endpoint = null;
    if (!listener) return;
    listener.close();
    listener.closeAllConnections();
    await once(listener, 'close');
  }

  private async serve(request: IncomingMessage, response: ServerResponse) {
    if (
      request.headers.origin !== undefined ||
      request.headers.host !== `127.0.0.1:${String(request.socket.localPort)}`
    )
      return response.writeHead(403).end();
    if (request.url !== this.path) return response.writeHead(404).end();
    if (request.method !== 'POST') return response.writeHead(405).end();
    if (request.headers.authorization !== this.authorization)
      return response.writeHead(401, { 'WWW-Authenticate': 'Bearer' }).end();
    const server = rawArgsServer(
      { name: this.name, version: this.version },
      () => this.listTools(),
      this.refuseUnknown,
      {
        instructions: this.instructions,
        nextAnswer: () =>
          once(this.requests, 'answered', {
            signal: AbortSignal.timeout(LIST_READ_TIMEOUT_MS),
          }).then(
            () => true,
            () => false,
          ),
      },
    );
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    response.once('close', () => {
      this.requests.emit('answered');
      void server.close();
    });
    try {
      await server.connect(transport);
      await transport.handleRequest(request, response);
    } catch {
      if (!response.headersSent) response.writeHead(400);
      response.end();
    }
  }
}
