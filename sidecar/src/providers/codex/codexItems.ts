// What a Codex thread item is, and how it reads as a DROIDEX tool row. Only the
// kinds the transcript shows are modelled; every other item Codex reports is one
// explicit no-op.
import { objectValue } from '../../values.js';
import { reasoningValue } from '../../modelCatalog.js';
import type { ChildSessionSignal } from '../childSessionSignal.js';
import { toolResultParts, type ToolResultParts } from '../../toolResultImages.js';
import { generatedImage, type GeneratedImage } from './codexImages.js';

// The tool name the transcript renders as an image card. Shared with the
// renderer by convention, the way every other tool row is matched by name.
const IMAGE_TOOL_NAME = 'image_generation';
// The tool name the preview follows as computer use. Codex names the bundled
// plugin's calls only by the server it happens to run, so the plugin is the key.
const COMPUTER_USE_TOOL_NAME = 'computer_use';
const COMPUTER_USE_PLUGIN_PREFIX = 'unified-computer-use@';
// A code-mode call to that plugin reports only its server namespace.
const COMPUTER_USE_NAMESPACE = 'mcp__cua_repl';

export interface FileUpdateChange {
  path: string;
  kind: { type: string; move_path?: string | null };
  diff: string;
}

export type ThreadItem =
  | { type: 'userMessage'; id: string; content: unknown[] }
  | { type: 'reasoning'; id: string; summary: string[]; content: string[] }
  | { type: 'agentMessage'; id: string; text: string; questions?: unknown }
  | {
      type: 'commandExecution';
      id: string;
      command: string;
      cwd: string;
      status: string;
      aggregatedOutput: string | null;
      exitCode: number | null;
    }
  | { type: 'fileChange'; id: string; changes: FileUpdateChange[]; status: string }
  | {
      type: 'mcpToolCall';
      id: string;
      server: string;
      tool: string;
      status: string;
      arguments: unknown;
      pluginId?: string | null;
      result: { content: unknown[] } | null;
      error: { message: string } | null;
    }
  | {
      type: 'dynamicToolCall';
      id: string;
      namespace: string;
      tool: string;
      status: string;
      arguments: unknown;
      contentItems: { type: string; text?: string; imageUrl?: string }[] | null;
      success: boolean | null;
    }
  | {
      type: 'functionCallOutput';
      id: string;
      name: string;
      namespace: string | null;
      output: string | unknown[];
    }
  | ({ type: 'imageGeneration'; status: string; revisedPrompt?: string | null } & GeneratedImage)
  | {
      type: 'collabAgentToolCall';
      id: string;
      tool: string;
      status: string;
      senderThreadId: string;
      receiverThreadIds: string[];
      prompt: string | null;
      model: string | null;
      reasoningEffort: string | null;
      // Last known status per receiver thread id (CollabAgentStatus).
      agentsStates: Partial<Record<string, { status: string; message: string | null }>>;
    }
  | {
      type: 'subAgentActivity';
      id: string;
      kind: string;
      agentThreadId: string;
      agentPath: string;
      // Known only for the activity that started the agent.
      model?: string | null;
      reasoningEffort?: string | null;
    }
  | { type: 'ignored' };

const MAPPED_ITEMS = new Set([
  'userMessage',
  'reasoning',
  'agentMessage',
  'commandExecution',
  'fileChange',
  'mcpToolCall',
  'dynamicToolCall',
  'functionCallOutput',
  'imageGeneration',
  'collabAgentToolCall',
  'subAgentActivity',
]);

export function threadItem(params: unknown): ThreadItem {
  const { item } = params as { item?: ThreadItem };
  if (!item || !MAPPED_ITEMS.has(item.type)) return { type: 'ignored' };
  if (
    item.type === 'agentMessage' &&
    (typeof item.id !== 'string' || typeof item.text !== 'string')
  )
    return { type: 'ignored' };
  // An image item reaches the filesystem, so its fields are checked before it
  // is admitted rather than trusted the way a text-only item can be.
  if (item.type === 'imageGeneration' && !isGeneratedImage(item)) return { type: 'ignored' };
  // Thread ids become a child session's stable identity; a malformed payload
  // must not reach admission as one.
  if (item.type === 'collabAgentToolCall' && !isCollabAgentToolCall(item))
    return { type: 'ignored' };
  if (item.type === 'subAgentActivity' && !isSubAgentActivity(item)) return { type: 'ignored' };
  if (item.type === 'dynamicToolCall' && !isDynamicToolCall(item)) return { type: 'ignored' };
  if (item.type === 'functionCallOutput' && !isFunctionCallOutput(item)) return { type: 'ignored' };
  if (item.type === 'userMessage' && (typeof item.id !== 'string' || !Array.isArray(item.content)))
    return { type: 'ignored' };
  if (
    item.type === 'reasoning' &&
    (typeof item.id !== 'string' ||
      !Array.isArray(item.summary) ||
      !Array.isArray(item.content) ||
      ![...item.summary, ...item.content].every((text) => typeof text === 'string'))
  )
    return { type: 'ignored' };
  return item;
}

function isFunctionCallOutput(item: Extract<ThreadItem, { type: 'functionCallOutput' }>): boolean {
  return (
    typeof item.id === 'string' &&
    item.id !== '' &&
    typeof item.name === 'string' &&
    item.name !== '' &&
    (item.namespace === null || typeof item.namespace === 'string') &&
    (typeof item.output === 'string' || Array.isArray(item.output))
  );
}

function isDynamicToolCall(item: Extract<ThreadItem, { type: 'dynamicToolCall' }>): boolean {
  return (
    typeof item.id === 'string' &&
    typeof item.namespace === 'string' &&
    typeof item.tool === 'string' &&
    typeof item.status === 'string' &&
    (item.contentItems === null ||
      (Array.isArray(item.contentItems) &&
        item.contentItems.every(
          (content) =>
            (content.type === 'inputText' && typeof content.text === 'string') ||
            (content.type === 'inputImage' && typeof content.imageUrl === 'string'),
        ))) &&
    (item.success === null || typeof item.success === 'boolean')
  );
}

function isCollabAgentToolCall(
  item: Extract<ThreadItem, { type: 'collabAgentToolCall' }>,
): boolean {
  const states = objectValue(item.agentsStates);
  return (
    typeof item.id === 'string' &&
    item.id !== '' &&
    typeof item.tool === 'string' &&
    typeof item.status === 'string' &&
    Array.isArray(item.receiverThreadIds) &&
    item.receiverThreadIds.every((id) => typeof id === 'string' && id !== '') &&
    [item.prompt, item.model, item.reasoningEffort].every(
      (value) => value == null || typeof value === 'string',
    ) &&
    states !== undefined &&
    Object.values(states).every((value) => {
      const state = objectValue(value);
      return (
        state !== undefined &&
        typeof state.status === 'string' &&
        (state.message == null || typeof state.message === 'string')
      );
    })
  );
}

function isSubAgentActivity(item: Extract<ThreadItem, { type: 'subAgentActivity' }>): boolean {
  return (
    typeof item.id === 'string' &&
    typeof item.kind === 'string' &&
    typeof item.agentThreadId === 'string' &&
    item.agentThreadId !== '' &&
    typeof item.agentPath === 'string' &&
    [item.model, item.reasoningEffort].every((value) => value == null || typeof value === 'string')
  );
}

function isGeneratedImage(item: Extract<ThreadItem, { type: 'imageGeneration' }>): boolean {
  return (
    typeof item.id === 'string' &&
    item.id !== '' &&
    typeof item.status === 'string' &&
    typeof item.result === 'string' &&
    (item.savedPath === undefined ||
      item.savedPath === null ||
      typeof item.savedPath === 'string') &&
    (item.revisedPrompt === undefined ||
      item.revisedPrompt === null ||
      typeof item.revisedPrompt === 'string') &&
    (item.failure === undefined || item.failure === null || typeof item.failure.type === 'string')
  );
}

export interface ToolCall {
  id: string;
  name: string;
  detail: string;
  args: unknown;
  failed: boolean;
  // The user stopped the turn, with Stop or Send now, before this call
  // finished. Codex reports it as an item status, so it is a fact, not a failure.
  interrupted: boolean;
}

// Tool names follow the conventions the transcript already classifies by:
// a shell name for commands, an edit name for patches, one name for computer
// use, and Claude's `mcp__` prefix for any other MCP tool.
export function toolCall(item: ThreadItem): ToolCall | undefined {
  if (item.type === 'functionCallOutput') {
    let name = item.name;
    if (item.namespace === COMPUTER_USE_NAMESPACE && item.name === 'js')
      name = COMPUTER_USE_TOOL_NAME;
    else if (item.namespace?.startsWith('mcp__')) {
      const server = item.namespace.slice('mcp__'.length);
      name = `mcp__${server.replaceAll('_', '-')}__${item.name}`;
    } else if (item.namespace) name = `${item.namespace}.${item.name}`;
    return {
      id: item.id,
      name,
      detail: item.name,
      // App-server exposes these outputs without their original inputs or status.
      args: undefined,
      failed: false,
      interrupted: false,
    };
  }
  const call = describeCall(item);
  // Codex reports a stop as the item's own status, whatever kind of call it
  // is, so one read covers them all.
  return call && { ...call, interrupted: 'status' in item && item.status === 'interrupted' };
}

function describeCall(item: ThreadItem): Omit<ToolCall, 'interrupted'> | undefined {
  if (item.type === 'commandExecution')
    return {
      id: item.id,
      name: 'Bash',
      detail: item.command,
      args: { command: item.command, cwd: item.cwd },
      failed: item.status !== 'completed' || (item.exitCode ?? 0) !== 0,
    };
  if (item.type === 'fileChange')
    return {
      id: item.id,
      name: 'Edit',
      detail: item.changes.map((change) => change.path).join('\n'),
      args: {
        path: item.changes[0]?.path,
        changes: item.changes.map((change) => `${change.kind.type} ${change.path}`),
      },
      failed: item.status !== 'completed',
    };
  if (item.type === 'imageGeneration')
    return {
      id: item.id,
      name: IMAGE_TOOL_NAME,
      detail: item.revisedPrompt ?? '',
      args: { prompt: item.revisedPrompt ?? '' },
      failed: item.status !== 'completed' || Boolean(item.failure),
    };
  if (item.type === 'mcpToolCall')
    return {
      id: item.id,
      name:
        typeof item.pluginId === 'string' && item.pluginId.startsWith(COMPUTER_USE_PLUGIN_PREFIX)
          ? COMPUTER_USE_TOOL_NAME
          : `mcp__${item.server}__${item.tool}`,
      detail: item.tool,
      args: item.arguments,
      // Codex reports a tool that answered with an error as completed, so the
      // error itself is what makes the row an error.
      failed: item.status !== 'completed' || item.error !== null,
    };
  if (item.type === 'dynamicToolCall')
    return {
      id: item.id,
      name: `mcp__${item.namespace.replaceAll('_', '-')}__${item.tool}`,
      detail: item.tool,
      args: item.arguments,
      failed: item.status !== 'completed' || item.success !== true,
    };
  // Only the spawn anchors a transcript row; later calls update its children.
  if (item.type === 'subAgentActivity' && item.kind === 'started')
    return {
      id: item.id,
      name: 'Subagent',
      detail: agentTaskName(item.agentPath) ?? '',
      args: {},
      failed: false,
    };
  if (item.type === 'collabAgentToolCall' && item.tool === 'spawnAgent')
    return {
      id: item.id,
      name: 'Subagent',
      detail: item.prompt ?? '',
      // The brief reaches the agent's own pane as a prompt row through
      // collabChildSignals; the parent's transcript does not keep a second copy.
      args: {},
      failed: item.status === 'failed',
    };
  return undefined;
}

// What a finished tool shows: its text, and the pictures an MCP or app tool
// answered with.
export function toolOutput(
  item: ThreadItem,
  streamed: string,
  appSessionId: string,
): ToolResultParts {
  if (item.type === 'mcpToolCall')
    return item.error ? { text: item.error.message } : toolResultParts(item.result?.content ?? []);
  if (item.type === 'dynamicToolCall') return toolResultParts(item.contentItems ?? []);
  if (item.type === 'functionCallOutput') return toolResultParts(item.output);
  return { text: toolText(item, streamed, appSessionId) };
}

function toolText(item: ThreadItem, streamed: string, appSessionId: string): string {
  if (item.type === 'commandExecution') return item.aggregatedOutput ?? streamed;
  // The path of the saved image, which is what the card renders; anything else
  // is the line shown in its place.
  if (item.type === 'imageGeneration') return generatedImage(appSessionId, item);
  if (item.type === 'fileChange') return patchText(item.changes);
  if (item.type === 'collabAgentToolCall') {
    if (item.status === 'failed') return 'Subagent spawn failed.';
    return item.status === 'interrupted' ? 'The turn was stopped before the agent started.' : '';
  }
  return streamed;
}

export function patchText(changes: FileUpdateChange[]): string {
  return changes.map((change) => change.diff).join('\n');
}

// The changes as a diff a person can read. Codex sends a unified diff for a
// file it updates and the bare content for one it adds or deletes, so those
// become one hunk each, the way a diff would show them. One plain update or
// add reads fine bare; a delete, a move or a second file shows only in its
// file header, so then every file gets one.
export function changesDiff(changes: FileUpdateChange[]): string {
  const headed =
    changes.length > 1 ||
    changes.some((change) => change.kind.type === 'delete' || change.kind.move_path);
  return changes
    .map((change) => {
      const body = changeBody(change);
      return headed ? `${fileHeader(change)}\n${body}` : body;
    })
    .join('\n');
}

function changeBody(change: FileUpdateChange): string {
  const added = change.kind.type === 'add';
  if (!added && change.kind.type !== 'delete') return change.diff;
  const lines = change.diff.replace(/\r?\n$/, '').split(/\r?\n/);
  const count = String(lines.length);
  const hunk = added ? `@@ -0,0 +1,${count} @@` : `@@ -1,${count} +0,0 @@`;
  return [hunk, ...lines.map((line) => (added ? '+' : '-') + line)].join('\n');
}

function fileHeader({ path, kind }: FileUpdateChange): string {
  if (kind.type === 'add') return `*** Add File: ${path}`;
  if (kind.type === 'delete') return `*** Delete File: ${path}`;
  const update = `*** Update File: ${path}`;
  return kind.move_path ? `${update}\n*** Move to: ${kind.move_path}` : update;
}

function childStatus(status: string | undefined): ChildSessionSignal['status'] {
  switch (status) {
    case 'pendingInit':
      return 'pending';
    case 'running':
      return 'running';
    case 'completed':
    case 'shutdown':
      return 'completed';
    case 'interrupted':
      return 'paused';
    case 'errored':
    case 'notFound':
      return 'failed';
    default:
      return undefined;
  }
}

// Codex names an agent by its place in the tree, "/root/count_the_numbers": the
// last step is the name its parent gave the task.
export function agentTaskName(path: string): string | undefined {
  const name = path
    .slice(path.lastIndexOf('/') + 1)
    .replaceAll('_', ' ')
    .trim();
  return name ? name.charAt(0).toUpperCase() + name.slice(1) : undefined;
}

export function collabChildSignals(
  item: ThreadItem,
  fallback: { modelId?: string | null; reasoningEffort?: string | null },
): ChildSessionSignal[] {
  if (item.type === 'subAgentActivity') {
    let status: ChildSessionSignal['status'] = 'running';
    if (item.kind === 'completed') status = 'completed';
    else if (item.kind === 'interrupted') status = 'paused';
    const label = agentTaskName(item.agentPath);
    const reasoningEffort = reasoningValue(item.reasoningEffort ?? undefined);
    return [
      {
        providerSessionId: item.agentThreadId,
        ...(item.kind === 'started' ? { toolUseId: item.id } : {}),
        ...(label ? { label } : {}),
        ...(item.model ? { modelId: item.model } : {}),
        ...(reasoningEffort ? { reasoningEffort } : {}),
        status,
        transcriptAvailable: true,
        streamFidelity: 'token',
      },
    ];
  }
  if (item.type !== 'collabAgentToolCall') return [];
  const isSpawn = item.tool === 'spawnAgent';
  const modelId = item.model ?? fallback.modelId;
  const reasoningEffort = reasoningValue(
    item.reasoningEffort ?? fallback.reasoningEffort ?? undefined,
  );
  if (isSpawn && item.status === 'failed' && item.receiverThreadIds.length === 0)
    return [
      {
        toolUseId: item.id,
        status: 'failed',
        ...(item.prompt ? { prompt: item.prompt } : {}),
        ...(modelId ? { modelId } : {}),
        ...(reasoningEffort ? { reasoningEffort } : {}),
        transcriptAvailable: false,
      },
    ];
  return item.receiverThreadIds.map((threadId): ChildSessionSignal => {
    const state = item.agentsStates[threadId];
    const status = childStatus(state?.status);
    return {
      providerSessionId: threadId,
      ...(isSpawn ? { toolUseId: item.id, status: status ?? 'running' } : {}),
      ...(isSpawn && item.prompt ? { prompt: item.prompt, transcriptHasPrompt: true } : {}),
      ...(isSpawn && modelId ? { modelId } : {}),
      ...(isSpawn && reasoningEffort ? { reasoningEffort } : {}),
      ...(state?.message ? { activity: { preview: state.message } } : {}),
      ...(status ? { status } : {}),
      transcriptAvailable: true,
      streamFidelity: 'token',
    };
  });
}
