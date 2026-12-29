import type { ToolCallUpdate, ToolKind } from '@agentclientprotocol/sdk/unstable';
import type { AcpRuntime } from '@droidex/protocol';
import { objectValue } from '../../values.js';

interface OwnedTool {
  serverName: string;
  toolName: string;
}

// Harnesses give the same built-in tool different names, and some give only a
// sentence. The kind is what they share, and these are names the feed knows.
const KIND_NAMES: Partial<Record<NonNullable<ToolCallUpdate['kind']>, string>> = {
  read: 'read',
  delete: 'delete',
  move: 'move',
  search: 'grep',
  execute: 'bash',
  fetch: 'webfetch',
};

export function valueAt(meta: unknown, path: readonly string[]): unknown {
  return path.reduce<unknown>((value, key) => objectValue(value)?.[key], meta);
}

function metaToolName(tool: ToolCallUpdate, path: AcpRuntime['toolNameMeta']): string | undefined {
  if (!path) return undefined;
  const value = valueAt(tool._meta, path);
  return typeof value === 'string' && value ? value : undefined;
}

type McpDispatcher = NonNullable<AcpRuntime['mcpDispatcher']>;

interface McpTarget {
  name: string;
  /** Keeps the server's name apart from the tool's, which `name` runs together. */
  id: string;
  /** Absent while the harness has not said it. No arguments are an empty object. */
  input?: unknown;
}

/** What a harness has said of one call, put together from every message about it. */
export interface HarnessCall extends Pick<ToolCallUpdate, 'content' | 'locations'> {
  kind: ToolKind | undefined;
  title: string | undefined;
  /** The harness's own name for the tool, and what it gave it. */
  name: string | undefined;
  input: unknown;
  /**
   * The MCP tool the call is for, when the harness calls those through one tool of
   * its own. It stays `contradicted` once two messages name different ones.
   */
  target: McpTarget | 'unsaid' | 'contradicted' | undefined;
  /** DROIDEX's own tool behind the call. */
  owned: OwnedTool | undefined;
  deletes: boolean;
  /** The one change an edit reports, as the arguments the feed draws a diff from. */
  change: Record<string, string> | undefined;
}

/** Adds a message about a call to what earlier ones said. A field it leaves empty is unchanged. */
export function harnessCall(
  tool: ToolCallUpdate,
  before: HarnessCall | undefined,
  { mcpDispatcher, toolNameMeta }: AcpRuntime,
  aliases: ReadonlyMap<string, string>,
): HarnessCall {
  const name = tool.name ?? metaToolName(tool, toolNameMeta) ?? before?.name;
  const input = saysNothing(tool.rawInput) ? (before?.input ?? tool.rawInput) : tool.rawInput;
  const title = tool.title ?? before?.title;
  const content = tool.content ?? before?.content;
  // A call that reads like the dispatcher's is one until the harness names its tool.
  const isDispatched =
    mcpDispatcher &&
    (name
      ? name === mcpDispatcher.name
      : before?.target !== undefined || saysTool(toolParts(input, mcpDispatcher)));
  const target = isDispatched
    ? // Its input can come before the name that says how to read it.
      dispatchTarget(before?.target ? tool.rawInput : input, before?.target, mcpDispatcher)
    : undefined;
  const calledName = typeof target === 'object' ? target.name : name;
  const saidKind = tool.kind ?? before?.kind;
  // The model can write a title, so it only counts when the harness gives no name.
  let owned = ownedTool(calledName, aliases);
  if (!target && !calledName && (!saidKind || saidKind === 'other')) {
    // Copilot guesses a kind from an MCP tool's name, then asks for it as "other" by the
    // tool's bare name. An earlier title counts only when that names the same tool.
    const announced = ownedTool(before?.title, aliases);
    owned =
      ownedTool(tool.title, aliases) ??
      before?.owned ??
      (announced?.toolName === tool.title ? announced : undefined);
  }
  // What it says of its own dispatcher is not about the tool: Antigravity calls that a command.
  const kind = target || owned ? 'other' : saidKind;
  return {
    name,
    input,
    title,
    content,
    locations: tool.locations ?? before?.locations,
    target,
    owned,
    kind,
    deletes: before?.deletes === true || deletesFiles(kind, input),
    change:
      kind === 'edit' && typeof input !== 'string'
        ? editedFile(tool.content, before?.change)
        : undefined,
  };
}

const saysNothing = (input: unknown) =>
  input == null || (typeof input === 'object' && Object.keys(input).length === 0);

/** What a dispatcher's input says of the tool it calls: its server, where that is apart, and its name. */
const toolParts = (input: unknown, { server, tool }: McpDispatcher): unknown[] =>
  [server, tool].filter((key) => key !== null).map((key) => objectValue(input)?.[key]);

const saysTool = (parts: unknown[]): boolean => parts.some((part) => part !== undefined);

function dispatchTarget(
  input: unknown,
  before: HarnessCall['target'],
  dispatcher: McpDispatcher,
): NonNullable<HarnessCall['target']> {
  if (before === 'contradicted') return before;
  if (saysNothing(input)) return before ?? 'unsaid';
  const call = objectValue(input);
  const parts = toolParts(input, dispatcher);
  const id = JSON.stringify(parts);
  if (typeof before !== 'object')
    return parts.every((part) => typeof part === 'string' && part)
      ? { name: parts.join('__'), id, input: call?.[dispatcher.input] }
      : 'unsaid';
  // Once it has named the tool, it can send that tool's own arguments alone.
  if (!saysTool(parts)) return { ...before, input };
  if (id !== before.id) return 'contradicted';
  return { ...before, input: call?.[dispatcher.input] ?? before.input };
}

/** Whether the harness has said all of what the call would do. */
export const isSettled = ({ target }: HarnessCall): boolean =>
  target === undefined || (typeof target === 'object' && target.input !== undefined);

/** What the tool behind the call is given. */
export const callInput = ({ target, input }: HarnessCall): unknown =>
  typeof target === 'object' ? target.input : input;

/** DROIDEX's servers join under a name with a random end, which no other server can carry. */
function ownedTool(
  name: string | null | undefined,
  aliases: ReadonlyMap<string, string>,
): OwnedTool | undefined {
  if (!name) return undefined;
  for (const [alias, serverName] of aliases) {
    const toolName = name.startsWith(alias)
      ? /^(?:__|[-_])([\w-]+)$/.exec(name.slice(alias.length))?.[1]
      : undefined;
    if (toolName) return { serverName, toolName };
  }
  return undefined;
}

/** The name the feed draws a call by, or nothing to keep its title. */
export function harnessToolName(call: HarnessCall): string | undefined {
  if (call.owned) return `mcp__${call.owned.serverName}__${call.owned.toolName}`;
  const name = typeof call.target === 'object' ? call.target.name : call.name;
  // A name in two parts is an MCP tool, whatever kind its server gave it.
  if (name?.includes('__')) return name;
  if (call.kind === 'edit') return typeof call.input === 'string' ? 'apply_patch' : 'edit';
  return (call.kind ? KIND_NAMES[call.kind] : undefined) ?? name;
}

/** The single file an edit changed. A message that shows no diff leaves the earlier one. */
function editedFile(
  content: ToolCallUpdate['content'],
  before: HarnessCall['change'],
): HarnessCall['change'] {
  const diffs = (content ?? []).filter((item) => item.type === 'diff');
  const [diff] = diffs;
  if (diffs.length === 0) return before;
  if (diffs.length > 1) return undefined;
  return { file_path: diff.path, old_string: diff.oldText ?? '', new_string: diff.newText };
}

/** A message about a call, in the words the feed draws it from. */
export function drawnCall<Update extends ToolCallUpdate>(
  update: Update,
  call: HarnessCall,
): Update {
  const name = harnessToolName(call);
  return {
    ...update,
    ...(name ? { name } : {}),
    ...(call.kind ? { kind: call.kind } : {}),
    ...(call.title ? { title: call.title } : {}),
    rawInput: call.change ?? callInput(call) ?? call.input,
  };
}

function deletesFiles(kind: ToolCallUpdate['kind'], input: unknown): boolean {
  if (kind === 'delete' || kind === 'move') return true;
  return (
    kind === 'edit' &&
    /deleted file mode|\*\*\* Delete File:|\+\+\+ [^\\]*\/dev\/null/.test(
      JSON.stringify(input ?? ''),
    )
  );
}
