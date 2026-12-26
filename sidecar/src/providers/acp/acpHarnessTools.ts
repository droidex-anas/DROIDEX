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

/** The MCP tool and arguments behind a call to the harness's dispatcher. */
export function dispatchedTool<Tool extends ToolCallUpdate>(
  tool: Tool,
  { mcpDispatcher, toolNameMeta }: AcpRuntime,
): Tool {
  if (!mcpDispatcher || metaToolName(tool, toolNameMeta) !== mcpDispatcher.name) return tool;
  const call = objectValue(tool.rawInput);
  const name = call?.[mcpDispatcher.tool];
  return typeof name === 'string'
    ? { ...tool, name, rawInput: call?.[mcpDispatcher.input] ?? {} }
    : tool;
}

/**
 * DROIDEX's own tool behind a call, or nothing. Its servers join under a name
 * with a random end, which no other server can carry.
 */
export function ownedTool(
  tool: ToolCallUpdate,
  aliases: ReadonlyMap<string, string>,
  nameMeta: AcpRuntime['toolNameMeta'],
): OwnedTool | undefined {
  if (tool.kind && tool.kind !== 'other') return undefined;
  const ownName = tool.name ?? metaToolName(tool, nameMeta);
  // The model can write a title, so it only counts when the harness gives no name.
  for (const name of [ownName ?? tool.title]) {
    if (!name) continue;
    for (const [alias, serverName] of aliases) {
      const toolName = name.startsWith(alias)
        ? /^(?:__|[-_])([\w-]+)$/.exec(name.slice(alias.length))?.[1]
        : undefined;
      if (toolName) return { serverName, toolName };
    }
  }
  return undefined;
}

/** The name the feed draws a call by, or nothing to keep its title. */
export function harnessToolName(
  tool: ToolCallUpdate,
  owned: OwnedTool | undefined,
  nameMeta: AcpRuntime['toolNameMeta'],
): string | undefined {
  if (owned) return `mcp__${owned.serverName}__${owned.toolName}`;
  const name = tool.name ?? metaToolName(tool, nameMeta);
  // A name in two parts is an MCP tool, whatever kind its server gave it.
  if (name?.includes('__')) return name;
  if (tool.kind === 'edit') return typeof tool.rawInput === 'string' ? 'apply_patch' : 'edit';
  return (tool.kind ? KIND_NAMES[tool.kind] : undefined) ?? name;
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
