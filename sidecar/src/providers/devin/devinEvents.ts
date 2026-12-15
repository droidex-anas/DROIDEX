import { randomUUID } from 'node:crypto';
import type { SessionNotification, ToolCallUpdate } from '@agentclientprotocol/sdk/unstable';
import type { NormalizedEvent } from '../../normalize.js';
import type { SessionRole, TranscriptEvent } from '@droidex/protocol';

export function devinToolName(tool: ToolCallUpdate): string {
  const name = tool.name ?? tool._meta?.['cognition.ai/inferenceToolName'];
  return typeof name === 'string' ? name : (tool.title ?? 'Tool');
}

export class DevinEvents {
  private readonly tools = new Map<string, ToolCallUpdate>();
  private readonly completed = new Set<string>();
  private forkPointId?: string;
  private tokensIn = 0;
  private tokensOut = 0;

  startTurn(): void {
    this.forkPointId = `devin-turn-${randomUUID()}`;
  }

  constructor(
    private readonly appSessionId: string,
    private readonly sessionId: string,
    private readonly role: SessionRole = 'primary',
  ) {}

  toolCall(toolCallId: string): ToolCallUpdate | undefined {
    return this.tools.get(toolCallId);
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
          toolName: devinToolName(tool),
          text: 'Interrupted',
          interrupted: true,
        }),
      );
    }
    events.push(this.transcript({ kind: 'status', text: 'Devin turn interrupted.' }));
    return events;
  }

  map({ update }: SessionNotification): NormalizedEvent[] {
    switch (update.sessionUpdate) {
      case 'agent_message_chunk':
      case 'agent_thought_chunk': {
        if (update.content.type !== 'text') return [];
        const messageId = update._meta?.['cognition.ai/streamingMessageId'];
        return [
          this.transcript({
            kind: update.sessionUpdate === 'agent_message_chunk' ? 'text' : 'thinking',
            text: update.content.text,
            ...(typeof messageId === 'string' ? { textUpdate: { messageId, kind: 'delta' } } : {}),
          }),
        ];
      }
      case 'tool_call':
      case 'tool_call_update': {
        const previous = this.tools.get(update.toolCallId);
        const tool = { ...previous, ...update, name: update.name ?? previous?.name };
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
            toolName: devinToolName(tool),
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
              toolName: devinToolName(tool),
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
        // Devin's counters describe one inference; cache reads/writes are input subsets.
        this.tokensIn += tokenCount(update._meta?.['cognition.ai/inputTokens']);
        this.tokensOut += tokenCount(update._meta?.['cognition.ai/outputTokens']);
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
        role: this.role,
        ts: Date.now(),
        ...(this.forkPointId ? { forkPointId: this.forkPointId } : {}),
        ...event,
      },
    };
  }
}

function tokenCount(value: unknown): number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : 0;
}
