// Converts @factory/droid-sdk stream events into bridge protocol shapes.
import type { DroidStreamEvent, ProgressLogEntry } from '@factory/droid-sdk';
import { bridgeFeature } from './missionFeatures.js';
import { droidErrorDetails } from './providers/droid/droidErrors.js';
import type {
  SessionRole,
  BridgeFeature,
  ChildSpawnLink,
  ModelSwitch,
  ProgressEntry,
  ReasoningEffort,
  TranscriptEvent,
} from '@droidex/protocol';
import { toolResultParts } from './toolResultImages.js';
import { numberValue, objectValue, trimmedString as str } from './values.js';
import {
  detectChildSession,
  isTaskToolName,
  slimChildSessionArgs,
  taskPrompt,
  taskResultChildUpdate,
  type TaskResultChildUpdate,
} from './subagentSignals.js';
import type { ChildSessionSignal } from './providers/childSessionSignal.js';
import { canvasToolProvenance, type ToolProvenance } from './canvas/canvasToolPresentation.js';
import { classifyNotification, extractNotification } from './normalizeNotifications.js';
import { droidPrAutofixNotice } from './sessionNotices.js';

export { extractCompactionNotification, extractNotification } from './normalizeNotifications.js';

let seq = 0;
const nextId = () => `${Date.now().toString(36)}-${(seq++).toString(36)}`;

export interface NormalizedProgressEntry extends ProgressEntry {
  workerProviderSessionId?: string;
  spawnId?: string;
}

function progressMessage(entry: Record<string, unknown>): string | undefined {
  if (typeof entry.message === 'string') return entry.message;
  if (typeof entry.summary === 'string') return entry.summary;
  return undefined;
}

export function mapProgress(entries: ProgressLogEntry[]): NormalizedProgressEntry[] {
  return entries.map((e) => {
    const any = e as Record<string, unknown>;
    const workerProviderSessionId =
      typeof any.workerSessionId === 'string' ? any.workerSessionId : undefined;
    const spawnId = typeof any.spawnId === 'string' ? any.spawnId : undefined;
    return {
      type: typeof any.type === 'string' ? any.type : 'entry',
      timestamp: typeof any.timestamp === 'string' ? any.timestamp : new Date().toISOString(),
      title: typeof any.title === 'string' ? any.title : undefined,
      message: progressMessage(any),
      featureId: typeof any.featureId === 'string' ? any.featureId : undefined,
      ...(workerProviderSessionId ? { workerProviderSessionId } : {}),
      ...(spawnId ? { spawnId } : {}),
    };
  });
}

function transcript(
  appSessionId: string,
  sourceSessionId: string,
  role: SessionRole,
  kind: TranscriptEvent['kind'],
  extra: Partial<TranscriptEvent>,
): TranscriptEvent {
  return { id: nextId(), appSessionId, sourceSessionId, role, ts: Date.now(), kind, ...extra };
}

export interface NormalizedEvent {
  transcript?: TranscriptEvent;
  toolProvenance?: ToolProvenance;
  features?: BridgeFeature[];
  progress?: NormalizedProgressEntry[];
  missionState?: string;
  missionChild?: {
    event: 'started' | 'completed';
    providerSessionId: string;
    exitCode?: number;
  };
  childSession?: ChildSessionSignal;
  // Child rows share the parent's connection. Claude attributes them to their
  // spawn; Codex names the native child thread. Both resolve to a logical child.
  childOwner?: ChildSpawnLink | { kind: 'provider-session'; id: string };
  tokens?: {
    tokensIn: number;
    tokensOut: number;
    contextTokens?: number;
    // The model's context window, for a provider that reports it with usage
    // instead of in its model catalog.
    maxContextTokens?: number;
  };
  // Only ever the primary conversation's own.
  harnessModelSwitch?: HarnessModelSwitch;
  // The name the harness generated for the chat.
  sessionTitle?: string;
  // Every MCP server the harness could not start; empty once none has failed.
  failedMcpServers?: string[];
  // Droid has taken up the prompt of this turn.
  promptTaken?: true;
  done?: boolean;
}

// A model the harness moved the chat to by itself, with the effort it reported
// for that model when it reported one.
export interface HarnessModelSwitch extends Required<ModelSwitch> {
  reasoningEffort?: ReasoningEffort;
}

function toolUseIdFrom(...values: unknown[]): string | undefined {
  for (const value of values) {
    const id = str(value);
    if (id) return id;
  }
  return undefined;
}

interface StreamEventMetadata {
  update?: Record<string, unknown>;
  subagentSessionId?: string;
  eventToolUseId?: string;
}

type ToolCallStreamEvent = Extract<DroidStreamEvent, { type: 'tool_call' | 'tool_call_delta' }>;
type ToolResultStreamEvent = Extract<DroidStreamEvent, { type: 'tool_result' }>;
type ErrorStreamEvent = Extract<DroidStreamEvent, { type: 'error' }>;

// Pre-validation stream metadata uses a loose object check; objectValue would
// also exclude arrays.
function streamObject(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : undefined;
}

function streamEventMetadata(raw: Record<string, unknown>): StreamEventMetadata {
  const update = streamObject(raw.update);
  return {
    update,
    subagentSessionId: str(raw.subagentSessionId) ?? str(update?.subagentSessionId),
    eventToolUseId: toolUseIdFrom(raw.toolUseId, update?.toolUseId),
  };
}

function isTokenUsageEventType(type: unknown): boolean {
  return type === 'token_usage_update' || type === 'session_token_usage_changed';
}

function isToolProgressEvent(ev: DroidStreamEvent, raw: Record<string, unknown>): boolean {
  return ev.type === 'tool_progress' || raw.type === 'tool_progress';
}

function tokenCount(value: unknown): number {
  return Number(value ?? 0) || 0;
}

function normalizeTokenUsage(raw: Record<string, unknown>): NormalizedEvent | null {
  const e = raw as Record<string, Record<string, unknown> | undefined>;
  const cumulative = (raw.type === 'session_token_usage_changed' ? e.tokenUsage : e) ?? {};
  // `session_token_usage_changed.tokenUsage` is cumulative for the root
  // session alone; inclusiveTokenUsage adds children and must never become
  // the parent total. It is not the current context window. Some provider
  // versions do not include `lastCallTokenUsage`; in that shape, publish cumulative totals
  // only and let getContextStats() remain authoritative for the meter.
  const context = e.lastCallTokenUsage ?? (raw.type === 'token_usage_update' ? e : undefined);
  // A cumulative frame with no usable usage fields carries no information:
  // publishing it would reset the session's accumulated totals to zero.
  const hasUsageField = [
    cumulative.inputTokens,
    cumulative.outputTokens,
    cumulative.cacheReadTokens,
    cumulative.cacheCreationTokens,
  ].some((value) => typeof value === 'number' && Number.isFinite(value));
  if (!hasUsageField) return null;
  const tokensIn =
    tokenCount(cumulative.inputTokens) +
    tokenCount(cumulative.cacheReadTokens) +
    tokenCount(cumulative.cacheCreationTokens);
  const tokensOut = tokenCount(cumulative.outputTokens);
  // Mirror the daemon's compaction threshold count (last call's input +
  // output + cacheRead) so the meter measures with the same stick that
  // decides when auto-compaction fires.
  const contextTokens = context
    ? tokenCount(context.inputTokens) +
      tokenCount(context.outputTokens) +
      tokenCount(context.cacheReadTokens)
    : undefined;
  return {
    tokens: {
      tokensIn,
      tokensOut,
      ...(contextTokens === undefined ? {} : { contextTokens }),
    },
  };
}

function normalizeToolProgress(metadata: StreamEventMetadata): NormalizedEvent | null {
  // The session id arrives here; the Task tool_call already gave the agent its
  // name and brief.
  const params = streamObject(metadata.update?.parameters) ?? {};
  const agentType = str(params.subagent_type) ?? str(params.subagentType);
  // Poll-style progress (e.g. TaskOutput's "Reading task output") carries the
  // polling call's tool_use id, not the spawn's. Only spawn-style progress
  // (identified by subagent params) may key the child by that id, or says that
  // the agent runs: a stopped one can still be polled.
  const isSpawnProgress = Boolean(agentType ?? taskPrompt(params));
  if (!metadata.subagentSessionId && !isSpawnProgress) return null;
  return {
    childSession: {
      providerSessionId: metadata.subagentSessionId,
      ...(isSpawnProgress ? { status: 'running', toolUseId: metadata.eventToolUseId } : {}),
    },
  };
}

function normalizeToolCallEvent(
  ev: ToolCallStreamEvent,
  metadata: StreamEventMetadata,
  appSessionId: string,
  sourceProviderSessionId: string,
  role: SessionRole,
): NormalizedEvent | null {
  const toolUse =
    ev.type === 'tool_call' ? { id: ev.toolUseId, name: ev.name, input: ev.input } : ev.toolUse;
  // A script's own calls stream as calls too, each naming the Script call it ran in.
  const parentToolUseId =
    ev.type === 'tool_call_delta' ? ev.toolUse.scriptExecution?.outerToolUseId : undefined;
  const toolUseId = toolUseIdFrom(toolUse.id, metadata.eventToolUseId);
  if (!toolUseId && !toolUse.name) return null;
  const toolProvenance = canvasToolProvenance(toolUse.name, toolUseId);
  const childSession = detectChildSession(
    toolUse.name,
    toolUse.input,
    metadata.subagentSessionId,
    toolUseId,
  );
  return {
    transcript: transcript(appSessionId, sourceProviderSessionId, role, 'tool_call', {
      toolName: toolUse.name,
      toolArgs: childSession ? slimChildSessionArgs(toolUse.input) : toolUse.input,
      // Stamp every tool_call with its stable id so the store/chat feed can
      // collapse the many streaming deltas of one call into a single event
      // (matching the replay path, which derives one block per tool-use).
      ...(toolUseId ? { toolUseId } : {}),
      ...(parentToolUseId ? { parentToolUseId } : {}),
    }),
    ...(toolProvenance ? { toolProvenance } : {}),
    ...(childSession ? { childSession } : {}),
  };
}

function taskResultSignal(
  ev: ToolResultStreamEvent,
  isTask: boolean,
  taskUpdate: TaskResultChildUpdate | undefined,
  resultProviderSessionId: string | undefined,
  toolUseId: string | undefined,
): NormalizedEvent {
  const childSession: ChildSessionSignal = { providerSessionId: resultProviderSessionId };
  // Only a Task tool's own result can be the spawn result; poll and
  // notification results must never rekey the child's spawn link.
  if (isTask && taskUpdate?.isSpawnResult !== false && toolUseId)
    childSession.toolUseId = toolUseId;
  if (isTask && ev.isError) {
    childSession.status = 'failed';
    childSession.transcriptAvailable = false;
    // An agent that never started has no transcript to hold its brief.
    childSession.transcriptHasPrompt = false;
  } else if (taskUpdate) {
    if (taskUpdate.status) childSession.status = taskUpdate.status;
    if (taskUpdate.activity) childSession.activity = taskUpdate.activity;
  } else if (!ev.isError) {
    // A result that parses as no task update is a foreground agent's answer.
    childSession.status = 'completed';
  }
  return { childSession };
}

function normalizeToolResultEvent(
  ev: ToolResultStreamEvent,
  metadata: StreamEventMetadata,
  appSessionId: string,
  sourceProviderSessionId: string,
  role: SessionRole,
): NormalizedEvent {
  const isTask = isTaskToolName(ev.toolName);
  const toolUseId = toolUseIdFrom(
    (ev as { toolUseId?: string }).toolUseId,
    metadata.eventToolUseId,
  );
  const toolProvenance = canvasToolProvenance(ev.toolName, toolUseId);
  const taskUpdate = ev.isError ? undefined : taskResultChildUpdate(ev.toolName, ev.content);
  const resultProviderSessionId = metadata.subagentSessionId ?? taskUpdate?.providerSessionId;
  const resultTranscript = () =>
    transcript(appSessionId, sourceProviderSessionId, role, 'tool_result', {
      toolName: ev.toolName,
      ...toolResultParts(ev.content),
      isError: ev.isError,
      ...(toolUseId ? { toolUseId } : {}),
    });
  // A successful subagent Task result is just the subagent's output, so it
  // surfaces only as a completion signal and never leaks into the main feed.
  // A *failed* spawn must stay visible, so keep its error transcript.
  if (resultProviderSessionId || isTask) {
    const signal = taskResultSignal(ev, isTask, taskUpdate, resultProviderSessionId, toolUseId);
    // A non-spawn result that merely *references* a subagent (a TaskOutput
    // poll) keeps its transcript: it carries the child's status signal, and
    // the feed, not the bridge, decides whether the body is worth showing.
    return isTask && !ev.isError ? signal : { ...signal, transcript: resultTranscript() };
  }
  return {
    transcript: resultTranscript(),
    ...(toolProvenance ? { toolProvenance } : {}),
  };
}

function normalizeErrorEvent(
  ev: ErrorStreamEvent,
  eventToolUseId: string | undefined,
  appSessionId: string,
  sourceProviderSessionId: string,
  role: SessionRole,
): NormalizedEvent {
  const details = droidErrorDetails(ev.message);
  return {
    transcript: transcript(appSessionId, sourceProviderSessionId, role, 'error', {
      ...details,
      ...(eventToolUseId ? { toolUseId: eventToolUseId } : {}),
    }),
  };
}

function childSessionFallback(metadata: StreamEventMetadata): NormalizedEvent | null {
  if (!metadata.subagentSessionId) return null;
  return {
    childSession: {
      providerSessionId: metadata.subagentSessionId,
      toolUseId: metadata.eventToolUseId,
    },
  };
}

// Translate a single SDK stream event into zero-or-one normalized bridge updates.
export function normalizeStreamEvent(
  appSessionId: string,
  sourceProviderSessionId: string,
  role: SessionRole,
  ev: DroidStreamEvent,
): NormalizedEvent | null {
  const raw = ev as unknown as Record<string, unknown>;
  if (isTokenUsageEventType(raw.type)) return normalizeTokenUsage(raw);

  // ToolProgress events nest the spawned subagent's session id under `update`.
  const metadata = streamEventMetadata(raw);
  if (isToolProgressEvent(ev, raw)) return normalizeToolProgress(metadata);

  switch (ev.type) {
    case 'assistant_text_delta':
      return {
        transcript: transcript(appSessionId, sourceProviderSessionId, role, 'text', {
          text: ev.text,
          forkPointId: ev.messageId,
        }),
      };
    case 'thinking_text_delta':
      return {
        transcript: transcript(appSessionId, sourceProviderSessionId, role, 'thinking', {
          text: ev.text,
        }),
      };
    case 'tool_call':
    case 'tool_call_delta':
      return normalizeToolCallEvent(ev, metadata, appSessionId, sourceProviderSessionId, role);
    case 'tool_result':
      return normalizeToolResultEvent(ev, metadata, appSessionId, sourceProviderSessionId, role);
    case 'error':
      return normalizeErrorEvent(
        ev,
        metadata.eventToolUseId,
        appSessionId,
        sourceProviderSessionId,
        role,
      );
    case 'mission_features_changed':
      return { features: ev.features.map(bridgeFeature) };
    case 'mission_progress_entry':
      return { progress: mapProgress(ev.progressLog) };
    case 'mission_state_changed':
      return { missionState: ev.state };
    case 'mission_worker_started':
      return {
        missionChild: { event: 'started', providerSessionId: ev.workerSessionId },
      };
    case 'mission_worker_completed':
      return {
        missionChild: {
          event: 'completed',
          providerSessionId: ev.workerSessionId,
          exitCode: ev.exitCode,
        },
      };
    case 'result':
      return { done: true };
    default:
      return childSessionFallback(metadata);
  }
}

export function normalizeNotification(
  appSessionId: string,
  sourceProviderSessionId: string,
  role: SessionRole,
  notification: Record<string, unknown>,
): NormalizedEvent[] {
  const raw = objectValue(extractNotification(notification));
  if (!raw) return [];
  if (raw.type === 'create_message') {
    const message = objectValue(raw.message);
    const notice = droidPrAutofixNotice(
      appSessionId,
      sourceProviderSessionId,
      role,
      { id: message?.id, message },
      numberValue(message?.createdAt),
    );
    if (notice) return [{ transcript: notice }];
  }
  const classification = classifyNotification(raw, role);
  if (!classification) return [];
  if (classification.kind === 'childSession')
    return [{ childSession: classification.childSession }];
  if (classification.kind === 'sessionTitle')
    return [{ sessionTitle: classification.sessionTitle }];
  if (classification.kind === 'text')
    return [
      {
        transcript: transcript(appSessionId, sourceProviderSessionId, role, 'text', {
          text: classification.text,
        }),
      },
    ];
  return classification.messages
    .map((message) =>
      normalizeStreamEvent(
        appSessionId,
        sourceProviderSessionId,
        role,
        message as DroidStreamEvent,
      ),
    )
    .filter((event): event is NormalizedEvent => event !== null);
}
