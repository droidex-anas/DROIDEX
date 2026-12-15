import { randomUUID } from 'node:crypto';
import type { SessionNotification, ToolCallUpdate, Usage } from '@agentclientprotocol/sdk/unstable';
import type { NormalizedEvent } from '../../normalize.js';
import type { TranscriptEvent } from '@droidex/protocol';

export function openCodeToolName(tool: ToolCallUpdate): string {
  return tool.name ?? tool.title ?? 'Tool';
}

export class OpenCodeEvents {
  private readonly tools = new Map<string, ToolCallUpdate>();
  private readonly completed = new Set<string>();
  private tokensIn?: number;
  private tokensOut?: number;
  private contextTokens?: number;
  private maxContextTokens?: number;
  private forkPointId?: string;

  constructor(
    private readonly appSessionId: string,
    private readonly sessionId: string,
  ) {}

  startTurn(): void {
    this.contextTokens = undefined;
    this.maxContextTokens = undefined;
    this.forkPointId = `opencode-turn-${randomUUID()}`;
  }

  interrupt(): NormalizedEvent[] {
    const events: NormalizedEvent[] = [];
    for (const tool of this.tools.values()) {
      if (this.completed.has(tool.toolCallId)) continue;
      this.completed.add(tool.toolCallId);
      events.push(
        this.transcript({
          kind: 'tool_result',
          toolUseId: tool.toolCallId,
          toolName: openCodeToolName(tool),
          text: 'Interrupted',
          interrupted: true,
        }),
      );
    }
    events.push(this.transcript({ kind: 'status', text: 'OpenCode turn interrupted.' }));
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
      case 'agent_thought_chunk': {
        if (update.content.type !== 'text') return [];
        const messageId =
          typeof update.messageId === 'string'
            ? update.messageId
            : typeof update._meta?.messageId === 'string'
              ? update._meta.messageId
              : undefined;
        return [
          this.transcript({
            kind: update.sessionUpdate === 'agent_message_chunk' ? 'text' : 'thinking',
            text: update.content.text,
            ...(messageId ? { textUpdate: { messageId, kind: 'delta' } } : {}),
          }),
        ];
      }
      case 'tool_call':
      case 'tool_call_update': {
        const tool = { ...this.tools.get(update.toolCallId), ...update };
        this.tools.set(tool.toolCallId, tool);
        if (this.completed.has(tool.toolCallId)) return [];
        const terminal = tool.status === 'completed' || tool.status === 'failed';
        let text = (tool.content ?? [])
          .flatMap((item) =>
            item.type === 'content' && item.content.type === 'text' ? [item.content.text] : [],
          )
          .join('\n');
        if (!text && tool.rawOutput !== undefined)
          text =
            typeof tool.rawOutput === 'string' ? tool.rawOutput : JSON.stringify(tool.rawOutput);
        const events = [
          this.transcript({
            kind: 'tool_call',
            toolUseId: tool.toolCallId,
            toolName: openCodeToolName(tool),
            toolArgs: tool.rawInput,
            ...(!terminal && tool.content != null ? { text } : {}),
          }),
        ];
        if (terminal) {
          this.completed.add(tool.toolCallId);
          events.push(
            this.transcript({
              kind: 'tool_result',
              toolUseId: tool.toolCallId,
              toolName: openCodeToolName(tool),
              text,
              isError: tool.status === 'failed',
            }),
          );
        }
        return events;
      }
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
        this.contextTokens = update.used;
        this.maxContextTokens = update.size;
        return [
          {
            tokens: {
              tokensIn: this.tokensIn ?? 0,
              tokensOut: this.tokensOut ?? 0,
              contextTokens: this.contextTokens,
              maxContextTokens: this.maxContextTokens,
            },
          },
        ];
      case 'compaction_update':
        return [
          this.transcript({
            kind: 'compaction',
            text:
              update.status === 'completed'
                ? 'OpenCode compacted the conversation.'
                : update.status === 'failed'
                  ? (update.error ?? 'OpenCode compaction failed.')
                  : 'OpenCode is compacting the conversation.',
            compactType: 'auto',
            ...(update.status === 'in_progress' ? { transient: true } : {}),
          }),
        ];
      default:
        return [];
    }
  }

  private transcript(
    event: Pick<TranscriptEvent, 'kind'> & Partial<TranscriptEvent>,
  ): NormalizedEvent {
    return {
      transcript: {
        id: randomUUID(),
        appSessionId: this.appSessionId,
        sourceSessionId: this.sessionId,
        role: 'primary',
        ts: Date.now(),
        ...(this.forkPointId ? { forkPointId: this.forkPointId } : {}),
        ...event,
      },
    };
  }
}
