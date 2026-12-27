import type { ToolCallUpdate } from '@agentclientprotocol/sdk/unstable';
import type { AcpRuntime } from '@droidex/protocol';
import { objectValue } from '../../values.js';

export interface OwnedTool {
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

function metaToolName(tool: ToolCallUpdate, path: AcpRuntime['toolNameMeta']): string | undefined {
  if (!path) return undefined;
  let value: unknown = tool._meta;
  for (const key of path) value = objectValue(value)?.[key];
  return typeof value === 'string' && value ? value : undefined;
}

/** A call as the harness has described it so far. It can take several messages, each with a part. */
export interface HarnessCall {
  /** The harness's own name for its tool and what it gave it, never a name DROIDEX chose. */
  name: string | undefined;
  input: unknown;
  kind: ToolCallUpdate['kind'];
  /**
   * Set when that tool is the harness's dispatcher: the MCP tool it calls, or
   * nothing in `target` until the harness has said which.
   */
  dispatch: { target: { name: string; input: unknown } | undefined } | undefined;
  /** DROIDEX's own tool behind the call. */
  owned: OwnedTool | undefined;
}

/** Adds what this message says of a call to what earlier ones did. */
export function harnessCall(
  tool: ToolCallUpdate,
  before: HarnessCall | undefined,
  { mcpDispatcher, toolNameMeta }: AcpRuntime,
  aliases: ReadonlyMap<string, string>,
): HarnessCall {
  const name = tool.name ?? metaToolName(tool, toolNameMeta) ?? before?.name;
  let input = tool.rawInput ?? before?.input;
  let dispatch: HarnessCall['dispatch'];
  if (mcpDispatcher && name === mcpDispatcher.name) {
    const known = before?.dispatch?.target;
    let target = tool.rawInput == null && known ? known : dispatchTarget(input, mcpDispatcher);
    if (!target && known) {
      // A later message can carry the MCP tool's own arguments, without naming it again.
      target = { name: known.name, input };
      input = before.input;
    }
    dispatch = { target };
  }
  // Its kind describes the dispatcher, and Antigravity calls that running a command.
  const kind = dispatch ? 'other' : (tool.kind ?? before?.kind);
  const calledName = dispatch?.target?.name ?? name;
  let owned: OwnedTool | undefined;
  if (!kind || kind === 'other') {
    // The model can write a title, so it only counts when the harness gives no name.
    owned = ownedTool(calledName ?? tool.title, aliases);
    if (!calledName) owned ??= before?.owned;
  }
  return { name, input, kind, dispatch, owned };
}

function dispatchTarget(
  value: unknown,
  { server, tool, input }: NonNullable<AcpRuntime['mcpDispatcher']>,
): { name: string; input: unknown } | undefined {
  const call = objectValue(value);
  const parts = (server === null ? [tool] : [server, tool]).map((key) => call?.[key]);
  if (!parts.every((part) => typeof part === 'string' && part)) return undefined;
  return { name: parts.join('__'), input: call?.[input] ?? {} };
}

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
  const name = call.dispatch?.target?.name ?? call.name;
  // A name in two parts is an MCP tool, whatever kind its server gave it.
  if (name?.includes('__')) return name;
  if (call.kind === 'edit') return typeof call.input === 'string' ? 'apply_patch' : 'edit';
  return (call.kind ? KIND_NAMES[call.kind] : undefined) ?? name;
}

/** The message with a dispatcher's call put as the MCP call it makes. */
export function withoutDispatcher<Tool extends ToolCallUpdate>(
  tool: Tool,
  call: HarnessCall,
): Tool {
  if (!call.dispatch) return tool;
  const { target } = call.dispatch;
  return {
    ...tool,
    name: target?.name,
    kind: 'other',
    rawInput: target ? target.input : call.input,
  };
}

/** The one change a finished edit reports, as the arguments the feed draws a diff from. */
export function editedFile(tool: ToolCallUpdate): Record<string, string> | undefined {
  const diffs = (tool.content ?? []).filter((item) => item.type === 'diff');
  const [diff] = diffs;
  if (diffs.length !== 1) return undefined;
  return { file_path: diff.path, old_string: diff.oldText ?? '', new_string: diff.newText };
}

export function deletesFiles({ kind, rawInput }: ToolCallUpdate): boolean {
  if (kind === 'delete' || kind === 'move') return true;
  return (
    kind === 'edit' &&
    /deleted file mode|\*\*\* Delete File:|\+\+\+ [^\\]*\/dev\/null/.test(
      JSON.stringify(rawInput ?? ''),
    )
  );
}
