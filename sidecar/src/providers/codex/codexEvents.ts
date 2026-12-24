// `codex app-server` notifications -> the normalized events every DROIDEX
// session already speaks (normalize.ts writes the same shapes from Droid's
// stream, claudeEvents.ts from Claude's).
//
// Deltas are the only source of assistant text and thinking: the completed item
// repeats the whole message, so re-emitting it would double every sentence. The
// completed item backfills one case, a message that streamed nothing at all.
import type { NormalizedEvent } from '../../normalize.js';
import type { TranscriptEvent } from '@droidex/protocol';
import type { ChildSessionSignal } from '../childSessionSignal.js';
import type { ProviderModelSettings } from '../session.js';
import { reasoningValue } from '../../modelCatalog.js';
import { errMsg } from '../../errors.js';
import { objectValue, trimmedString } from '../../values.js';
import { usageLimitDetails } from '../usageLimit.js';
import { askedWhileWorking, type FileChangeDetail } from './codexApprovals.js';
import { CANVAS_MCP_SERVER_NAME, CANVAS_TOOL_NAMES } from '../../canvas/canvasMcpNames.js';
import type { ToolProvenance } from '../../canvas/canvasToolPresentation.js';
import { imageUsageLimit } from './codexImages.js';
import type { CodexRateLimits } from './codexRateLimits.js';
import {
  agentTaskName,
  collabChildSignals,
  changesDiff,
  patchText,
  threadItem,
  toolCall,
  toolOutput,
  type FileUpdateChange,
  type ThreadItem,
} from './codexItems.js';

// A notification payload is untrusted: every reader below returns undefined
// rather than throwing, so an unknown shape cannot escape the transport's
// stdout listener.
export interface CodexTurn {
  id: string;
  status?: string;
  error?: Error;
}

export function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

export function turnOf(params: unknown, rateLimits: CodexRateLimits): CodexTurn | undefined {
  if (!isObject(params) || !isObject(params.turn)) return undefined;
  const { id, status } = params.turn;
  if (typeof id !== 'string') return undefined;
  const error = turnError(params.turn.error, rateLimits);
  return {
    id,
    ...(typeof status === 'string' ? { status } : {}),
    ...(error ? { error } : {}),
  };
}

export function errorOf(
  params: unknown,
  rateLimits: CodexRateLimits,
): { error: Error; willRetry: boolean } | undefined {
  if (!isObject(params)) return undefined;
  const error = turnError(params.error, rateLimits);
  return error ? { error, willRetry: params.willRetry === true } : undefined;
}

// `mcpServer/startupStatus/updated`: Codex reports every configured MCP server
// starting and then settling.
const MCP_STARTUP_STATES = ['starting', 'ready', 'failed', 'cancelled'] as const;

export interface McpServerStatus {
  name: string;
  status: (typeof MCP_STARTUP_STATES)[number];
}

export function mcpServerStatus(params: unknown): McpServerStatus | undefined {
  if (!isObject(params)) return undefined;
  // The whole name: it is the key that reports a server once.
  const name = typeof params.name === 'string' ? params.name.trim() : '';
  const status = MCP_STARTUP_STATES.find((state) => state === params.status);
  return name && status ? { name, status } : undefined;
}

// Only the account's usage limit fails a turn on quota. `rateLimitExceeded` is
// a throughput limit that Codex often retries by itself.
function turnError(value: unknown, rateLimits: CodexRateLimits): Error | undefined {
  if (!isObject(value) || typeof value.message !== 'string') return undefined;
  return value.codexErrorInfo === 'usageLimitExceeded'
    ? rateLimits.usageLimitError(value.message)
    : new Error(value.message);
}

// The notifications this mapper translates. The session owns the rest of the
// turn's lifecycle (thread/started, turn/started, turn/completed, error) and
// everything else Codex reports is ignored.
export const MAPPED_NOTIFICATIONS = [
  'item/agentMessage/delta',
  'item/reasoning/textDelta',
  'item/reasoning/summaryTextDelta',
  'item/started',
  'item/completed',
  'item/commandExecution/outputDelta',
  'item/fileChange/patchUpdated',
  'thread/tokenUsage/updated',
  'turn/plan/updated',
] as const;

interface DeltaParams {
  itemId: string;
  delta: string;
}

interface PatchParams {
  itemId: string;
  changes: FileUpdateChange[];
}

function deltaOf(params: Record<string, unknown>): DeltaParams | undefined {
  const { itemId, delta } = params;
  return typeof itemId === 'string' && typeof delta === 'string' ? { itemId, delta } : undefined;
}

function patchOf(params: Record<string, unknown>): PatchParams | undefined {
  const { itemId, changes } = params;
  if (typeof itemId !== 'string' || !Array.isArray(changes)) return undefined;
  return { itemId, changes: changes as FileUpdateChange[] };
}

function tokenUsageOf(params: Record<string, unknown>): ThreadTokenUsage | undefined {
  const usage = params.tokenUsage;
  if (!isObject(usage) || !isObject(usage.total) || !isObject(usage.last)) return undefined;
  return usage as unknown as ThreadTokenUsage;
}

// A tool call still running: what it is about, for an approval card that has to
// describe it, and the output collected so far.
interface OpenTool {
  changes?: FileUpdateChange[];
  detail: string;
  output: string;
}

function canvasProvenance(item: ThreadItem): ToolProvenance | undefined {
  if (item.type !== 'mcpToolCall' && item.type !== 'dynamicToolCall') return undefined;
  const serverName =
    item.type === 'mcpToolCall' ? item.server : item.namespace.replaceAll('_', '-');
  if (
    serverName !== CANVAS_MCP_SERVER_NAME ||
    !CANVAS_TOOL_NAMES.some((name) => name === item.tool)
  )
    return undefined;
  return { serverName, toolName: item.tool, toolUseId: item.id };
}

let sequence = 0;
// A distinct suffix from normalize.ts's and claudeEvents.ts's ids so no two
// providers can mint the same transcript id.
const nextId = (): string => `${Date.now().toString(36)}-x${(sequence++).toString(36)}`;

export class CodexEventMapper {
  private readonly tools = new Map<string, OpenTool>();
  // Message items that have already reached the transcript through their deltas.
  private readonly streamed = new Set<string>();
  private readonly streamedThinking = new Set<string>();
  private readonly children = new Map<string, ChildSessionSignal>();
  private readonly startingMcpServers = new Set<string>();
  private readonly failedMcpServers = new Set<string>();
  // The first settle is always reported, so a relaunched chat drops the
  // failures its previous run left on the session.
  private failedMcpServersChanged = true;

  constructor(
    private readonly appSessionId: string,
    private model: ProviderModelSettings = {},
  ) {}

  beginTurn(): void {
    this.tools.clear();
    this.streamed.clear();
    this.streamedThinking.clear();
  }

  setModel(model: ProviderModelSettings): void {
    this.model = model;
  }

  modelSettings(): ProviderModelSettings {
    return this.model;
  }

  // Every payload is read through a reader that answers undefined for a shape
  // this build does not recognize: a notification is not worth throwing out of
  // the transport's synchronous stdout listener.
  map(method: string, params: unknown, activeTurnId?: string): NormalizedEvent[] {
    if (!isObject(params)) return [];
    // The turn an item belongs to is where a fork of its answer cuts.
    const forkPointId = typeof params.turnId === 'string' ? params.turnId : undefined;
    switch (method) {
      case 'item/agentMessage/delta':
        return this.delta('text', deltaOf(params), forkPointId);
      case 'item/reasoning/textDelta':
      case 'item/reasoning/summaryTextDelta':
        return this.delta('thinking', deltaOf(params));
      case 'item/started': {
        const item = threadItem(params);
        return [...this.started(item), ...this.childEvents(item)];
      }
      case 'item/completed': {
        const item = threadItem(params);
        return [...this.completed(item, forkPointId), ...this.childEvents(item)];
      }
      case 'item/commandExecution/outputDelta':
        return this.appendOutput(deltaOf(params));
      case 'item/fileChange/patchUpdated':
        return this.replacePatch(patchOf(params));
      case 'thread/tokenUsage/updated': {
        const usage = tokenUsageOf(params);
        return usage ? [tokens(usage)] : [];
      }
      case 'turn/plan/updated':
        return activeTurnId !== undefined &&
          params.turnId === activeTurnId &&
          Array.isArray(params.plan)
          ? this.planUpdate(params.plan)
          : [];
      default:
        return [];
    }
  }

  childThreadStarted(params: unknown, parentThreadId: string | undefined): NormalizedEvent[] {
    if (!parentThreadId || !isObject(params) || !isObject(params.thread)) return [];
    const {
      id,
      parentThreadId: parent,
      source,
      agentNickname,
      agentRole,
      model,
      reasoningEffort,
    } = params.thread;
    if (parent !== parentThreadId || typeof id !== 'string' || !id) return [];
    const spawn = objectValue(objectValue(objectValue(source)?.subAgent)?.thread_spawn);
    const label =
      (typeof spawn?.agent_path === 'string' ? agentTaskName(spawn.agent_path) : undefined) ??
      trimmedString(agentNickname);
    const effort = reasoningValue(reasoningEffort);
    return this.updateChild({
      providerSessionId: id,
      role: agentRole === 'validator' ? 'validator' : 'worker',
      ...(label ? { label } : {}),
      ...(typeof model === 'string' ? { modelId: model } : {}),
      ...(effort ? { reasoningEffort: effort } : {}),
      transcriptAvailable: true,
      streamFidelity: 'token',
    });
  }

  private childEvents(item: ThreadItem): NormalizedEvent[] {
    return collabChildSignals(item, this.model).flatMap((signal) => this.updateChild(signal));
  }

  private updateChild(signal: ChildSessionSignal): NormalizedEvent[] {
    const id = signal.providerSessionId;
    // A spawn that failed before receiving a thread has no provider id; its
    // terminal signal still has to reach the child-session store.
    if (!id) return signal.status === 'failed' ? [{ childSession: signal }] : [];
    const previous = this.children.get(id);
    const child = { ...previous, ...signal };
    // Closing a failed thread is not a successful run. A new running state can resume it.
    if (previous?.status === 'failed' && child.status === 'completed') child.status = 'failed';
    // Codex thread metadata names no model; a child no spawn call configured
    // runs on the parent's.
    if (!child.modelId && this.model.modelId) {
      child.modelId = this.model.modelId;
      child.reasoningEffort ??= reasoningValue(this.model.reasoningEffort ?? undefined);
    }
    this.children.set(id, child);
    return [{ childSession: child }];
  }

  // What a pending approval is about. A file-change approval carries no detail
  // of its own, so the open item it belongs to is the only description there is.
  toolDetail(itemId: string): FileChangeDetail | undefined {
    const tool = this.tools.get(itemId);
    if (!tool) return undefined;
    if (!tool.changes) return { detail: tool.detail };
    return {
      detail: tool.detail,
      diff: changesDiff(tool.changes),
      changes: tool.changes.map(({ path, kind }) => ({ path, kind })),
      creates: tool.changes.every((change) => change.kind.type === 'add'),
    };
  }

  fileChanges(itemId: string): FileUpdateChange[] {
    return this.tools.get(itemId)?.changes ?? [];
  }

  // A server failing is not the turn's error but a standing fact about the
  // session, so it lands on the session rather than in the transcript. Codex
  // starts every configured server at once; the failed set is reported when
  // they have all settled, and again only when a retry changes it.
  mcpStatusEvents({ name, status }: McpServerStatus): NormalizedEvent[] {
    if (status === 'starting') {
      this.startingMcpServers.add(name);
      return [];
    }
    this.startingMcpServers.delete(name);
    const wasFailed = this.failedMcpServers.has(name);
    if (status === 'failed') this.failedMcpServers.add(name);
    else this.failedMcpServers.delete(name);
    if (wasFailed !== (status === 'failed')) this.failedMcpServersChanged = true;
    if (this.startingMcpServers.size > 0 || !this.failedMcpServersChanged) return [];
    this.failedMcpServersChanged = false;
    return [{ failedMcpServers: [...this.failedMcpServers] }];
  }

  statusEvent(text: string): NormalizedEvent {
    return { transcript: this.transcript('status', { text }) };
  }

  errorEvent(error: unknown): NormalizedEvent {
    return {
      transcript: this.transcript('error', {
        text: errMsg(error),
        isError: true,
        ...usageLimitDetails(error),
      }),
    };
  }

  private delta(
    kind: 'text' | 'thinking',
    params: DeltaParams | undefined,
    forkPointId?: string,
  ): NormalizedEvent[] {
    if (!params?.delta) return [];
    if (kind === 'text') this.streamed.add(params.itemId);
    else this.streamedThinking.add(params.itemId);
    return [
      {
        transcript: this.transcript(kind, {
          text: params.delta,
          textUpdate: { messageId: params.itemId, kind: 'delta' },
          ...(forkPointId ? { forkPointId } : {}),
        }),
      },
    ];
  }

  // Codex keeps its plan off the item stream. It joins the transcript as the
  // plan call every harness shares, answered at once because nothing runs.
  private planUpdate(plan: unknown[]): NormalizedEvent[] {
    const todos = plan.flatMap((step) =>
      isObject(step) ? [{ content: step.step, status: step.status }] : [],
    );
    const toolUseId = nextId();
    return [
      {
        transcript: this.transcript('tool_call', {
          toolName: 'TodoWrite',
          toolArgs: { todos },
          toolUseId,
        }),
      },
      {
        transcript: this.transcript('tool_result', { toolName: 'TodoWrite', text: '', toolUseId }),
      },
    ];
  }

  private appendOutput(params: DeltaParams | undefined): NormalizedEvent[] {
    if (!params) return [];
    const tool = this.tools.get(params.itemId);
    if (tool) tool.output += params.delta;
    return [];
  }

  private replacePatch(params: PatchParams | undefined): NormalizedEvent[] {
    if (!params) return [];
    const tool = this.tools.get(params.itemId);
    if (tool) {
      tool.detail = params.changes.map((change) => change.path).join('\n');
      tool.output = patchText(params.changes);
      tool.changes = params.changes;
    }
    return [];
  }

  private started(item: ThreadItem): NormalizedEvent[] {
    if (item.type === 'functionCallOutput') return [];
    const call = toolCall(item);
    if (!call) return [];
    const provenance = canvasProvenance(item);
    this.tools.set(call.id, {
      detail: call.detail,
      output: '',
      ...(item.type === 'fileChange' ? { changes: item.changes } : {}),
    });
    return [
      {
        ...(provenance ? { toolProvenance: provenance } : {}),
        transcript: this.transcript('tool_call', {
          toolName: call.name,
          toolArgs: call.args,
          toolUseId: call.id,
        }),
      },
    ];
  }

  private completed(item: ThreadItem, forkPointId: string | undefined): NormalizedEvent[] {
    if (item.type === 'userMessage') {
      const text = item.content
        .flatMap((value) => {
          if (!isObject(value) || value.type !== 'text' || typeof value.text !== 'string')
            return [];
          return [value.text];
        })
        .join('\n');
      return text ? [{ transcript: this.transcript('text', { text, author: 'user' }) }] : [];
    }
    if (item.type === 'reasoning') {
      if (this.streamedThinking.delete(item.id)) return [];
      const text = (item.content.length ? item.content : item.summary).join('\n\n');
      return text
        ? [
            {
              transcript: this.transcript('thinking', {
                text,
                textUpdate: { messageId: item.id, kind: 'snapshot' },
              }),
            },
          ]
        : [];
    }
    if (item.type === 'agentMessage') {
      const asked = askedWhileWorking(item);
      if (asked)
        return [
          {
            transcript: this.transcript('tool_call', {
              toolName: 'AskUser',
              toolArgs: { questions: asked.questions },
              toolUseId: asked.id,
            }),
          },
        ];
      // A message that never streamed is visible nowhere else.
      if (this.streamed.delete(item.id) || !item.text) return [];
      return [
        {
          transcript: this.transcript('text', {
            text: item.text,
            textUpdate: { messageId: item.id, kind: 'snapshot' },
            ...(forkPointId ? { forkPointId } : {}),
          }),
        },
      ];
    }
    const call = toolCall(item);
    if (!call) return [];
    const provenance = canvasProvenance(item);
    const open = this.tools.get(call.id);
    this.tools.delete(call.id);
    const events: NormalizedEvent[] = [
      {
        ...(provenance ? { toolProvenance: provenance } : {}),
        transcript: this.transcript('tool_result', {
          toolName: call.name,
          ...toolOutput(item, open?.output ?? '', this.appSessionId),
          isError: call.failed && !call.interrupted,
          toolUseId: call.id,
          ...(call.interrupted ? { interrupted: true as const } : {}),
        }),
      },
    ];
    const limit = item.type === 'imageGeneration' ? imageUsageLimit(item.failure) : undefined;
    if (limit) events.push(this.errorEvent(limit));
    return events;
  }

  private transcript(
    kind: TranscriptEvent['kind'],
    extra: Partial<TranscriptEvent>,
  ): TranscriptEvent {
    return {
      id: nextId(),
      appSessionId: this.appSessionId,
      sourceSessionId: this.appSessionId,
      role: 'primary',
      ts: Date.now(),
      kind,
      ...extra,
    };
  }
}

interface TokenUsageBreakdown {
  totalTokens: number;
  inputTokens: number;
  outputTokens: number;
}

interface ThreadTokenUsage {
  total: TokenUsageBreakdown;
  last: TokenUsageBreakdown;
  modelContextWindow: number | null;
}

// `total` is the thread's running cost; `last` is the most recent call, which is
// what currently occupies the context window.
function tokens(usage: ThreadTokenUsage): NormalizedEvent {
  return {
    tokens: {
      tokensIn: count(usage.total.inputTokens),
      tokensOut: count(usage.total.outputTokens),
      contextTokens: count(usage.last.totalTokens),
      ...(usage.modelContextWindow ? { maxContextTokens: usage.modelContextWindow } : {}),
    },
  };
}

// A counter Codex did not send has not been spent; publishing NaN instead would
// travel all the way into the stored summary.
function count(value: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}
