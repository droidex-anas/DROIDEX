import { randomUUID } from 'node:crypto';
import type { SessionNotification, ToolCallUpdate, Usage } from '@agentclientprotocol/sdk/unstable';
import type { NormalizedEvent } from '../../normalize.js';
import { toolResultParts, type ToolResultParts } from '../../toolResultImages.js';
import type { SessionRole, TranscriptEvent } from '@droidex/protocol';
import type { AcpProviderKind } from './acpForkSeed.js';

export function acpToolName(tool: ToolCallUpdate, metaToolNameKey?: string): string {
  const name = tool.name ?? (metaToolNameKey ? tool._meta?.[metaToolNameKey] : undefined);
  return typeof name === 'string' ? name : (tool.title ?? 'Tool');
}

export interface AcpEventsConfig {
  provider: AcpProviderKind;
  label: string;
  metaToolNameKey?: string;
  messageId?: (update: {
    messageId?: string | null;
    _meta?: Record<string, unknown> | null;
  }) => string | undefined;
  cumulativeUsageMeta?: boolean;
  supportCompaction?: boolean;
}

export const DEVIN_EVENTS_CONFIG: AcpEventsConfig = {
  provider: 'devin',
  label: 'Devin',
  metaToolNameKey: 'cognition.ai/inferenceToolName',
  messageId: (update) => {
    const id = update._meta?.['cognition.ai/streamingMessageId'];
    return typeof id === 'string' ? id : undefined;
  },
  cumulativeUsageMeta: true,
};

export const OPENCODE_EVENTS_CONFIG: AcpEventsConfig = {
  provider: 'opencode',
  label: 'OpenCode',
  messageId: (update) => {
    if (typeof update.messageId === 'string') return update.messageId;
    return typeof update._meta?.messageId === 'string' ? update._meta.messageId : undefined;
  },
  supportCompaction: true,
};

export class AcpEvents {
  // Calls still running. A finished call can hold a whole screenshot or diff.
  private readonly tools = new Map<string, ToolCallUpdate>();
  private readonly completed = new Set<string>();
  private forkPointId?: string;
  private tokensIn = 0;
  private tokensOut = 0;
  private contextTokens?: number;
  private maxContextTokens?: number;

  constructor(
    private readonly config: AcpEventsConfig,
    private readonly appSessionId: string,
    private readonly sessionId: string,
    private readonly role: SessionRole = 'primary',
  ) {}

  startTurn(): void {
    this.contextTokens = undefined;
    this.maxContextTokens = undefined;
    this.forkPointId = `${this.config.provider}-turn-${randomUUID()}`;
  }

  toolCall(toolCallId: string): ToolCallUpdate | undefined {
    return this.tools.get(toolCallId);
  }

  status(text: string): NormalizedEvent {
    return this.transcript({ kind: 'status', text });
  }

  interrupt(): NormalizedEvent[] {
    const events: NormalizedEvent[] = [];
    for (const tool of this.tools.values()) {
      this.completed.add(tool.toolCallId);
      events.push(
        this.transcript({
          kind: 'tool_result',
          toolUseId: tool.toolCallId,
          toolName: this.toolName(tool),
          text: 'Interrupted',
          interrupted: true,
        }),
      );
    }
    this.tools.clear();
    events.push(
      this.transcript({ kind: 'status', text: `${this.config.label} turn interrupted.` }),
    );
    return events;
  }

  usage(usage: Usage | null | undefined): NormalizedEvent[] {
    if (!usage) return [];
    this.tokensIn =
      usage.inputTokens + (usage.cachedReadTokens ?? 0) + (usage.cachedWriteTokens ?? 0);
    this.tokensOut = usage.outputTokens + (usage.thoughtTokens ?? 0);
    return [
      {
        tokens: {
          tokensIn: this.tokensIn,
          tokensOut: this.tokensOut,
          ...(this.contextTokens !== undefined ? { contextTokens: this.contextTokens } : {}),
          ...(this.maxContextTokens !== undefined
            ? { maxContextTokens: this.maxContextTokens }
            : {}),
        },
      },
    ];
  }

  map({ update }: SessionNotification): NormalizedEvent[] {
    switch (update.sessionUpdate) {
      case 'agent_message_chunk':
      case 'agent_thought_chunk':
        return this.mapChunk(update);
      case 'tool_call':
      case 'tool_call_update':
        return this.mapToolUpdate(update);
      // The whole plan, sent again on every change. It joins the transcript as
      // the plan call every harness shares, answered at once because nothing runs.
      case 'plan': {
        const toolUseId = randomUUID();
        return [
          this.transcript({
            kind: 'tool_call',
            toolUseId,
            toolName: 'TodoWrite',
            toolArgs: { todos: update.entries },
          }),
          this.transcript({ kind: 'tool_result', toolUseId, toolName: 'TodoWrite', text: '' }),
        ];
      }
      case 'session_info_update':
        return typeof update.title === 'string' && update.title.trim()
          ? [{ sessionTitle: update.title }]
          : [];
      case 'usage_update':
        if (this.config.cumulativeUsageMeta) {
          // Per-inference counters; cache reads/writes are input subsets.
          this.tokensIn += tokenCount(update._meta?.['cognition.ai/inputTokens']);
          this.tokensOut += tokenCount(update._meta?.['cognition.ai/outputTokens']);
        }
        this.contextTokens = update.used;
        this.maxContextTokens = update.size;
        return [
          {
            tokens: {
              tokensIn: this.tokensIn,
              tokensOut: this.tokensOut,
              contextTokens: update.used,
              maxContextTokens: update.size,
            },
          },
        ];
      case 'compaction_update':
        return this.config.supportCompaction ? this.mapCompaction(update) : [];
      default:
        return [];
    }
  }

  private mapChunk(
    update: Extract<
      SessionNotification['update'],
      { sessionUpdate: 'agent_message_chunk' | 'agent_thought_chunk' }
    >,
  ): NormalizedEvent[] {
    if (update.content.type !== 'text') return [];
    const messageId = this.config.messageId?.(update);
    return [
      this.transcript({
        kind: update.sessionUpdate === 'agent_message_chunk' ? 'text' : 'thinking',
        text: update.content.text,
        ...(messageId ? { textUpdate: { messageId, kind: 'delta' } } : {}),
      }),
    ];
  }

  private mapToolUpdate(update: ToolCallUpdate): NormalizedEvent[] {
    if (this.completed.has(update.toolCallId)) return [];
    const previous = this.tools.get(update.toolCallId);
    const tool = { ...previous, ...update, name: update.name ?? previous?.name };
    this.tools.set(tool.toolCallId, tool);
    const terminal = tool.status === 'completed' || tool.status === 'failed';
    const { text, images } = toolParts(tool, terminal);
    const events = [
      this.transcript({
        kind: 'tool_call',
        toolUseId: tool.toolCallId,
        toolName: this.toolName(tool),
        toolArgs: tool.rawInput,
        ...(!terminal && tool.content != null ? { text } : {}),
      }),
    ];
    if (terminal) {
      this.completed.add(tool.toolCallId);
      this.tools.delete(tool.toolCallId);
      events.push(
        this.transcript({
          kind: 'tool_result',
          toolUseId: tool.toolCallId,
          toolName: this.toolName(tool),
          text,
          ...(images ? { images } : {}),
          isError: tool.status === 'failed',
        }),
      );
    }
    return events;
  }

  private mapCompaction(
    update: Extract<SessionNotification['update'], { sessionUpdate: 'compaction_update' }>,
  ): NormalizedEvent[] {
    let text = `${this.config.label} is compacting the conversation.`;
    if (update.status === 'completed') text = `${this.config.label} compacted the conversation.`;
    else if (update.status === 'failed')
      text = update.error ?? `${this.config.label} compaction failed.`;
    return [
      this.transcript({
        kind: 'compaction',
        text,
        compactType: 'auto',
        ...(update.status === 'in_progress' ? { transient: true } : {}),
      }),
    ];
  }

  private toolName(tool: ToolCallUpdate): string {
    return acpToolName(tool, this.config.metaToolNameKey);
  }

  private transcript(
    event: Pick<TranscriptEvent, 'kind'> & Partial<TranscriptEvent>,
  ): NormalizedEvent {
    return {
      transcript: {
        id: randomUUID(),
        appSessionId: this.appSessionId,
        sourceSessionId: this.sessionId,
        role: this.role,
        ts: Date.now(),
        ...(this.forkPointId ? { forkPointId: this.forkPointId } : {}),
        ...event,
      },
    };
  }
}

// The call's text and, once it has finished, the pictures it returned, such as
// a screenshot. Each picture is saved as a file, so its bytes never reach the
// transcript, and only the final update pays for decoding them.
function toolParts(tool: ToolCallUpdate, withImages: boolean): ToolResultParts {
  const parts = toolResultParts(
    (tool.content ?? []).flatMap((item) =>
      item.type === 'content' &&
      (item.content.type === 'text' || (withImages && item.content.type === 'image'))
        ? [item.content]
        : [],
    ),
  );
  if (parts.text || tool.rawOutput === undefined) return parts;
  if (typeof tool.rawOutput === 'string') return { ...parts, text: tool.rawOutput };
  // Structured output beside a saved picture can hold that picture's bytes.
  return parts.images ? parts : { text: JSON.stringify(tool.rawOutput) };
}

function tokenCount(value: unknown): number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : 0;
}
