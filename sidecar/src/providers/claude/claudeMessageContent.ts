import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk';

import { canvasToolProvenance } from '../../canvas/canvasToolPresentation.js';

type StreamEvent = Extract<SDKMessage, { type: 'stream_event' }>['event'];
type Assistant = Extract<SDKMessage, { type: 'assistant' }>;

export type ClaudeContent =
  | { kind: 'text' | 'thinking'; text: string; messageId: string }
  | { kind: 'tool_call'; id: string; name: string; input: unknown; transient?: true };

interface ToolBlock {
  id: string;
  name: string;
  json: string;
  /** A canvas create or write named its design before its input finished. */
  named?: boolean;
  reported?: boolean;
}

interface MessageState {
  id?: string;
  modelId?: string;
  streamedKinds: Set<'text' | 'thinking'>;
  blocks: Map<number, ToolBlock | undefined>;
}

const TOOL_BLOCK_TYPES = new Set(['tool_use', 'server_tool_use', 'mcp_tool_use']);

// The CLI repeats each completed block, not the whole message. Native message
// ids correlate additive blocks, and each source owns its own stream state.
export class ClaudeMessageContent {
  private readonly sources = new Map<string | null, MessageState>();

  modelId(parentToolUseId: string | null): string | undefined {
    return this.state(parentToolUseId).modelId;
  }

  stream(event: StreamEvent, parentToolUseId: string | null): ClaudeContent[] {
    const state = this.state(parentToolUseId);
    switch (event.type) {
      case 'message_start':
        state.id = event.message.id;
        state.modelId = event.message.model;
        state.streamedKinds.clear();
        state.blocks.clear();
        return [];
      case 'content_block_start': {
        const tool = toolBlock(event.content_block);
        state.blocks.set(event.index, tool ? { ...tool, json: '' } : undefined);
        // Announced as it starts, so the turn shows its step while a long input
        // streams. This snapshot is live only; the call is stored when its block stops.
        return tool
          ? [{ kind: 'tool_call', id: tool.id, name: tool.name, input: {}, transient: true }]
          : [];
      }
      case 'content_block_delta': {
        const delta = event.delta;
        if (delta.type === 'input_json_delta') {
          const tool = state.blocks.get(event.index);
          if (!tool) return [];
          tool.json += delta.partial_json;
          return namedCanvasCall(tool);
        }
        if (delta.type !== 'text_delta' && delta.type !== 'thinking_delta') return [];
        const text = delta.type === 'text_delta' ? delta.text : delta.thinking;
        if (!text) return [];
        if (!state.id)
          throw new Error(
            'Claude text arrived without its native message_start. Start a new chat.',
          );
        const kind = delta.type === 'thinking_delta' ? 'thinking' : 'text';
        state.streamedKinds.add(kind);
        return [
          {
            kind,
            text,
            messageId: state.id,
          },
        ];
      }
      case 'content_block_stop': {
        const tool = state.blocks.get(event.index);
        if (!tool || tool.reported) return [];
        tool.reported = true;
        return [
          { kind: 'tool_call', id: tool.id, name: tool.name, input: parseToolInput(tool.json) },
        ];
      }
      // Keep the completed message until the next native id: its per-block
      // assistant frames can arrive after message_stop and must not repeat it.
      default:
        return [];
    }
  }

  // A started tool waits for its block stop, unless `reportToolUseId` names it:
  // a failed request can end that call before the stop arrives.
  assistant(
    message: Assistant,
    reportToolUseId?: string,
  ): { streamed: boolean; content: ClaudeContent[] } {
    const state = this.state(message.parent_tool_use_id);
    if (state.id !== message.message.id) {
      state.id = message.message.id;
      state.streamedKinds.clear();
      state.blocks.clear();
    }
    state.modelId = message.message.model;
    const started = new Map(
      [...state.blocks.values()].flatMap((tool) => (tool ? [[tool.id, tool] as const] : [])),
    );
    const content: ClaudeContent[] = [];
    for (const block of message.message.content) {
      const tool = toolBlock(block);
      if (tool) {
        const startedTool = started.get(tool.id);
        if (startedTool && (startedTool.reported || tool.id !== reportToolUseId)) continue;
        if (startedTool) startedTool.reported = true;
        content.push({ kind: 'tool_call', ...tool, input: Reflect.get(block, 'input') });
        continue;
      }
      if (message.error) continue;
      if (block.type !== 'text' && block.type !== 'thinking') continue;
      const text = block.type === 'text' ? block.text : block.thinking;
      if (!text) continue;
      const kind = block.type === 'thinking' ? 'thinking' : 'text';
      if (state.streamedKinds.has(kind)) continue;
      if (!state.id)
        throw new Error(
          'Claude assistant text is missing its native message id. Start a new chat.',
        );
      content.push({
        kind,
        text,
        messageId: state.id,
      });
    }
    return { streamed: state.streamedKinds.size > 0 || state.blocks.size > 0, content };
  }

  unfinishedCalls(
    onlyParentToolUseId?: string,
  ): { toolUseId: string; parentToolUseId: string | null }[] {
    const calls: { toolUseId: string; parentToolUseId: string | null }[] = [];
    for (const [parentToolUseId, state] of this.sources) {
      if (onlyParentToolUseId !== undefined && onlyParentToolUseId !== parentToolUseId) continue;
      for (const tool of state.blocks.values()) {
        if (!tool || tool.reported) continue;
        tool.reported = true;
        calls.push({ toolUseId: tool.id, parentToolUseId });
      }
    }
    return calls;
  }

  private state(parentToolUseId: string | null): MessageState {
    let state = this.sources.get(parentToolUseId);
    if (!state) {
      state = { streamedKinds: new Set(), blocks: new Map() };
      this.sources.set(parentToolUseId, state);
    }
    return state;
  }
}

export function toolBlock(block: { type: string }): { id: string; name: string } | undefined {
  if (!TOOL_BLOCK_TYPES.has(block.type)) return undefined;
  const { id, name } = block as unknown as { id: string; name: string };
  return { id, name };
}

const NAMED_EARLY = new Set(['canvas_create', 'canvas_write']);
// The top-level fields that open the input, each a plain scalar, up to its
// designId. A nested value before it ends the read, so it never looks inside one.
// A nested or escaped field before the designId, or an escaped designId, leaves
// the call unnamed until it completes; so does canvas_create, whose ids sit in `frames`.
const LEADING_DESIGN_ID =
  /^\s*\{(?:\s*"\w+"\s*:\s*(?:"[^"\\]*"|null|true|false|-?\d+(?:\.\d+)?)\s*,)*\s*"designId"\s*:\s*"([\w-]{1,128})"/;

// A canvas create or write is announced again once its designId can be read,
// so the board shows its agent at work on that design before the whole source
// has arrived.
function namedCanvasCall(tool: ToolBlock): ClaudeContent[] {
  if (tool.reported || tool.named) return [];
  const toolName = canvasToolProvenance(tool.name, tool.id)?.toolName;
  if (!toolName || !NAMED_EARLY.has(toolName)) return [];
  const designId = LEADING_DESIGN_ID.exec(tool.json)?.[1];
  if (!designId) return [];
  tool.named = true;
  return [
    { kind: 'tool_call', id: tool.id, name: tool.name, input: { designId }, transient: true },
  ];
}

function parseToolInput(json: string): unknown {
  if (!json) return {};
  try {
    return JSON.parse(json) as unknown;
  } catch {
    // An interrupted tool block can end before its input is complete.
    return {};
  }
}
