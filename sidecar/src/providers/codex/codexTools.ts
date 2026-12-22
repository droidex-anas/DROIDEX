import type { DroidTool, SdkMcpServer } from '@factory/droid-sdk/node';
import { z } from 'zod';
import { zodToJsonSchema } from 'zod-to-json-schema';
import {
  permissionTarget,
  automationToolDisplayTitle,
} from '../../automations/permissionPolicy.js';
import { mcpGrantSignature } from '../../mcpGrant.js';
import { toolInputFailure } from '../../mcpToolUtils.js';
import { nextInteractionRequestId, type ProviderInteractions } from '../interactions.js';
import { SESSIONS_MCP_SERVER_NAME, sessionsToolDisplay } from '../../sessionsMcpPolicy.js';
import { objectValue } from '../../values.js';
import { canvasToolFailure } from '../../canvas/canvasMcpValidation.js';
import { BROWSER_MCP_SERVER_NAME } from '../../browser/browserMcpName.js';
import { CANVAS_MCP_SERVER_NAME } from '../../canvas/canvasMcpNames.js';
import { PROJECT_MCP_SERVER_NAME } from '../../projects/projectMcpPolicy.js';
import { COMPUTER_USE_MCP_SERVER_NAME } from '../../computerUse/computerUsePolicy.js';
import { LIBRARY_MCP_SERVER_NAME, libraryToolDisplay } from '../../library/libraryMcpPolicy.js';
import type { OpenPrompts } from './codexApprovals.js';
import type { JsonRpcId } from './appServer.js';

interface CodexTool {
  type: 'function';
  name: string;
  description: string;
  inputSchema: ReturnType<typeof zodToJsonSchema>;
  deferLoading: true;
}

interface CodexNamespace {
  type: 'namespace';
  name: string;
  description: string;
  tools: CodexTool[];
}

interface ToolReply {
  contentItems: ({ type: 'inputText'; text: string } | { type: 'inputImage'; imageUrl: string })[];
  success: boolean;
}

/** What the bridge needs from the Codex session it answers for. */
export interface CodexToolSession {
  appSessionId: string;
  interactions: ProviderInteractions;
  /** The prompts of the running turn, so its approvals end with it. */
  prompts: OpenPrompts;
  threadId: () => string | undefined;
  /** The turn a call may still run in; undefined while none is, or it is being stopped. */
  turnId: () => string | undefined;
  isLive: () => boolean;
}

const TOOL_NAME = /^[a-zA-Z0-9_-]+$/;
const AUTOMATIONS_DESCRIPTION =
  'DROIDEX automations: schedule a prompt or a recurring task, and list, change, pause, run now or remove scheduled ones.';
const NAMESPACE_DESCRIPTIONS = new Map([
  [
    SESSIONS_MCP_SERVER_NAME,
    'DROIDEX app tools: start, list, read, message or stop ordinary sidebar chats, request reports and check harness usage limits.',
  ],
  [
    CANVAS_MCP_SERVER_NAME,
    'DROIDEX Canvas: make exploration, comparison, and visualization interactive. Read the attached canvas and frame source, create, write, edit, view, arrange and remove frames, annotate the board, export and import images, read, save or apply design systems, and check the app’s code against its design system.',
  ],
  [
    PROJECT_MCP_SERVER_NAME,
    'DROIDEX Project: plan the goal, start and steer workers, check pull requests, set wakes, and ask or tell the user.',
  ],
  [
    BROWSER_MCP_SERVER_NAME,
    'DROIDEX browser: open, read, click, fill in and check web pages in the browser the user sees, and read what they picked in Design Mode.',
  ],
  [
    COMPUTER_USE_MCP_SERVER_NAME,
    "DROIDEX computer use: read, click and type in the user's Mac apps in the background.",
  ],
  [
    LIBRARY_MCP_SERVER_NAME,
    'DROIDEX Library: search and read shared memory across harnesses, record verified facts, propose standing rules, and save, search, or read versioned artifacts.',
  ],
]);

function isChatTool(server: string, name: string) {
  return server === SESSIONS_MCP_SERVER_NAME && !name.startsWith('secret_');
}

export class CodexToolBridge {
  readonly declarations: CodexNamespace[];
  /** Names the deferred namespaces up front; without it a chat outside a
      project never looks them up and says DROIDEX gave it no tools. */
  readonly instructions: string | undefined;
  private readonly tools = new Map<
    string,
    { serverName: string; tool: DroidTool; input: z.ZodObject<Record<string, z.ZodTypeAny>> }
  >();

  constructor(
    servers: SdkMcpServer[],
    private readonly session: CodexToolSession,
  ) {
    const namespaces = new Set<string>();
    this.declarations = servers.map((server) => {
      const namespace = server.name.replaceAll('-', '_');
      if (!TOOL_NAME.test(namespace)) throw new Error(`Invalid Codex tool namespace: ${namespace}`);
      if (namespaces.has(namespace))
        throw new Error(`Reserved in-app MCP namespace collision: ${namespace}`);
      namespaces.add(namespace);
      const tools = server.tools.map((tool) => {
        if (!TOOL_NAME.test(tool.name)) throw new Error(`Invalid Codex tool name: ${tool.name}`);
        const shape = z.object(tool.inputSchema ?? {});
        const input =
          server.name === CANVAS_MCP_SERVER_NAME || isChatTool(server.name, tool.name)
            ? shape.strict()
            : shape;
        this.tools.set(`${namespace}/${tool.name}`, { serverName: server.name, tool, input });
        return {
          type: 'function' as const,
          name: tool.name,
          description: tool.description ?? '',
          inputSchema: withoutTupleItems(
            zodToJsonSchema(input, { target: 'jsonSchema7', $refStrategy: 'none' }),
          ),
          deferLoading: true as const,
        };
      });
      return {
        type: 'namespace',
        name: namespace,
        // The only text the model sees before it looks a deferred tool up.
        description: NAMESPACE_DESCRIPTIONS.get(server.name) ?? AUTOMATIONS_DESCRIPTION,
        tools,
      };
    });
    this.instructions = this.declarations.length
      ? [
          "This chat runs inside DROIDEX, the user's desktop app for coding agents, and DROIDEX has given it these tools. They are available now; only their full definitions load when you look them up. Use them whenever the user asks about DROIDEX, its Library (memory & artifacts), chats, threads, projects, sidebar or automations, or wants a web page or an app on their Mac used:",
          ...this.declarations.map(({ name, description }) => `- ${name}: ${description}`),
        ].join('\n')
      : undefined;
  }

  async call(id: JsonRpcId, params: unknown): Promise<ToolReply> {
    const threadId = this.session.threadId();
    const turnId = this.session.turnId();
    const found = this.resolve(params, threadId);
    if ('contentItems' in found) return found;
    const call = objectValue(params);
    if (!turnId || call?.turnId !== turnId)
      return reply('This DROIDEX turn is no longer active.', false);
    const { serverName, tool, input } = found;
    const signature = mcpGrantSignature(serverName, tool.name, input);
    const display =
      sessionsToolDisplay(
        serverName,
        tool.name,
        input,
        this.session.interactions.sessionFolder?.(),
      ) ?? libraryToolDisplay(serverName, tool.name);
    const outcome = await this.session.prompts.ask(id, (signal) =>
      this.session.interactions.requestApproval({
        signal,
        request: {
          appSessionId: this.session.appSessionId,
          requestId: nextInteractionRequestId(),
          kind: 'mcp',
          canAlwaysAllow: Boolean(signature),
          title: display?.title ?? automationToolDisplayTitle(serverName, tool.name) ?? tool.name,
          detail: display?.detail ?? JSON.stringify(input),
          raw: { toolName: `mcp__${serverName}__${tool.name}`, input },
        },
        confirmationType: 'mcp_tool',
        mcpTools: [permissionTarget({ serverName, toolName: tool.name }, input)],
        ...(signature ? { signature } : {}),
      }),
    );
    if (
      !this.session.isLive() ||
      this.session.threadId() !== threadId ||
      this.session.turnId() !== turnId
    )
      return reply('This DROIDEX turn ended before the tool ran.', false);
    if (!outcome.startsWith('proceed')) return reply('The user declined this tool.', false);
    return await run(tool, input);
  }

  /** The tool a call names and its parsed input, or the reply that refuses it. */
  private resolve(
    params: unknown,
    threadId: string | undefined,
  ): ToolReply | { serverName: string; tool: DroidTool; input: Record<string, unknown> } {
    const call = objectValue(params);
    if (!call || !threadId || call.threadId !== threadId || !this.session.isLive())
      return reply('This DROIDEX chat is no longer available.', false);
    const entry =
      typeof call.namespace === 'string' && typeof call.tool === 'string'
        ? this.tools.get(`${call.namespace}/${call.tool}`)
        : undefined;
    if (!entry)
      return reply(
        'Unknown DROIDEX tool. This thread may have been started by an earlier DROIDEX; a new chat has the current DROIDEX tools.',
        false,
      );
    // Project handlers check their fields and answer in the Project's own words;
    // a zero-argument call may leave arguments out, but never send a non-object.
    if (entry.serverName === PROJECT_MCP_SERVER_NAME) {
      const input = call.arguments === undefined ? {} : objectValue(call.arguments);
      if (!input) return reply('Invalid tool arguments: expected an object.', false);
      return { serverName: entry.serverName, tool: entry.tool, input };
    }
    try {
      return {
        serverName: entry.serverName,
        tool: entry.tool,
        input: entry.input.parse(call.arguments),
      };
    } catch (error) {
      if (isChatTool(entry.serverName, entry.tool.name) && error instanceof z.ZodError)
        return reply(toolInputFailure(error, call.arguments), false);
      if (entry.serverName === CANVAS_MCP_SERVER_NAME && error instanceof z.ZodError)
        return reply(canvasToolFailure(error), false);
      return reply(`Invalid tool arguments: ${message(error)}`, false);
    }
  }
}

/**
 * Codex reads `items` as one schema and rejects a tuple's list of schemas
 * ("invalid type: map, expected a string"), which fails the whole chat. A
 * tuple keeps its length through minItems and maxItems, so its entries become
 * one item schema; the bridge still parses every call against the full zod schema.
 */
export function withoutTupleItems<T>(schema: T): T {
  if (Array.isArray(schema)) return schema.map(withoutTupleItems) as T;
  if (!schema || typeof schema !== 'object') return schema;
  const node: Record<string, unknown> = Object.fromEntries(
    Object.entries(schema).map(([key, value]: [string, unknown]) => [
      key,
      withoutTupleItems(value),
    ]),
  );
  if (Array.isArray(node.items)) {
    const items: unknown[] = node.items;
    const distinct = [...new Map(items.map((item) => [JSON.stringify(item), item])).values()];
    node.items = distinct.length === 1 ? distinct[0] : { anyOf: distinct };
  }
  return node as T;
}

async function run(tool: DroidTool, input: Record<string, unknown>): Promise<ToolReply> {
  try {
    const result = await tool.handler(input);
    if (typeof result === 'string') return reply(result, true);
    // A picture goes to Codex as a picture: a screenshot it cannot see is no answer.
    const contentItems: ToolReply['contentItems'] = [];
    for (const item of result.content) {
      if (item.type === 'text') contentItems.push({ type: 'inputText', text: item.text });
      else if (item.type === 'image')
        contentItems.push({
          type: 'inputImage',
          imageUrl: `data:${item.mimeType};base64,${item.data}`,
        });
      else return reply('This tool returned content Codex cannot display.', false);
    }
    return { contentItems, success: result.isError !== true };
  } catch (error) {
    return reply(message(error), false);
  }
}

function reply(text: string, success: boolean): ToolReply {
  return { contentItems: [{ type: 'inputText', text }], success };
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
