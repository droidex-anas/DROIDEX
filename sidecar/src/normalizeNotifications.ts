// Extracts the semantic content of Droid SDK notifications before stream normalization.
import { convertNotificationToStreamMessage } from '@factory/droid-sdk';
import type { SessionRole } from '@droidex/protocol';
import type { ChildSessionSignal } from './providers/childSessionSignal.js';
import { backgroundTaskCompletion } from './subagentSignals.js';
import { parseSkillActivation, type SkillActivation } from './skillSignals.js';
import { objectValue, trimmedString as str } from './values.js';

// Daemon auto-compaction runs in place (same session id) and announces itself
// only through raw notifications: a `droid_working_state_changed` to
// `compacting_conversation` when it starts and a `session_compacted` when it
// finishes. Neither survives convertNotificationToStreamMessage as a usable
// stream event, so callers detect them here before the generic conversion.
export interface CompactionNotification {
  kind: 'started' | 'completed';
  removedCount: number;
  summaryId?: string;
}

export function extractNotification(notification: Record<string, unknown>): unknown {
  const params = objectValue(notification.params);
  if (params && 'notification' in params) return params.notification;
  if ('notification' in notification) return notification.notification;
  return notification;
}

export function extractCompactionNotification(
  notification: Record<string, unknown>,
): CompactionNotification | null {
  const note = objectValue(extractNotification(notification));
  if (!note) return null;
  if (note.type === 'droid_working_state_changed' && note.newState === 'compacting_conversation') {
    return { kind: 'started', removedCount: 0 };
  }
  if (note.type !== 'session_compacted') return null;
  const summaryId = typeof note.summaryId === 'string' ? note.summaryId : undefined;
  const parsedRemovedCount = Number(note.removedCount ?? 0);
  const removedCount =
    Number.isFinite(parsedRemovedCount) && parsedRemovedCount > 0 ? parsedRemovedCount : 0;
  const completed: CompactionNotification = { kind: 'completed', removedCount };
  if (summaryId) completed.summaryId = summaryId;
  return completed;
}

export type NotificationClassification =
  | { kind: 'childSession'; childSession: ChildSessionSignal }
  | { kind: 'sessionTitle'; sessionTitle: string }
  | { kind: 'text'; text: string }
  | { kind: 'stream'; messages: unknown[] };

function notificationMessages(
  converted: ReturnType<typeof convertNotificationToStreamMessage>,
): unknown[] {
  if (Array.isArray(converted)) return converted;
  return converted ? [converted] : [];
}

export function classifyNotification(
  raw: Record<string, unknown>,
  role: SessionRole,
): NotificationClassification | undefined {
  const startedChild = childSessionAvailableFrom(raw);
  if (startedChild) return { kind: 'childSession', childSession: startedChild };
  const backgroundTask = backgroundTaskCompletionFrom(raw);
  if (backgroundTask) return { kind: 'childSession', childSession: backgroundTask };
  const sessionTitle = sessionTitleFrom(raw);
  if (sessionTitle) return { kind: 'sessionTitle', sessionTitle };
  const skillActivation = skillActivationFromNotification(raw);
  if (skillActivation) return { kind: 'text', text: skillActivation.message };
  // The primary turn stream already emits tool calls from these messages.
  if (role === 'primary' && raw.type === 'create_message') return undefined;
  // The SDK conversion retypes this tally as `token_usage_update` and drops
  // `lastCallTokenUsage`, which would make normalize read the cumulative
  // lifetime totals as the current context window. Forward the raw shape so
  // the meter only ever counts the last call.
  if (raw.type === 'session_token_usage_changed') return { kind: 'stream', messages: [raw] };
  const converted = convertNotificationToStreamMessage(raw);
  return { kind: 'stream', messages: notificationMessages(converted) };
}

function sessionTitleFrom(raw: unknown): string | undefined {
  const notification = objectValue(raw);
  return notification?.type === 'session_title_updated' ? str(notification.title) : undefined;
}

function skillActivationFromNotification(raw: unknown): SkillActivation | undefined {
  const notification = objectValue(raw);
  if (notification?.type !== 'create_message') return undefined;
  const record = objectValue(notification.message);
  if (record?.role !== 'user' || record.visibility !== 'user_only') return undefined;
  if (!Array.isArray(record.content) || record.content.length !== 1) return undefined;
  const text = objectValue(record.content[0])?.text;
  return typeof text === 'string' ? parseSkillActivation(text) : undefined;
}

// The Droid CLI announces a Task subagent's own session as soon as it starts.
// Without it the child is only known from the Task result, after it finished.
function childSessionAvailableFrom(raw: unknown): ChildSessionSignal | undefined {
  const notification = objectValue(raw);
  if (notification?.type !== 'child_session_available') return undefined;
  const providerSessionId = str(notification.childSessionId);
  if (!providerSessionId) return undefined;
  const toolUseId = str(notification.toolUseId);
  const label = str(notification.description);
  const signal: ChildSessionSignal = { providerSessionId, status: 'running' };
  if (toolUseId) signal.toolUseId = toolUseId;
  if (label) signal.label = label;
  return signal;
}

function backgroundTaskCompletionFrom(raw: unknown): ReturnType<typeof backgroundTaskCompletion> {
  const notification = objectValue(raw);
  if (notification?.type !== 'create_message') return undefined;
  const content = objectValue(notification.message)?.content;
  if (!Array.isArray(content)) return undefined;
  const text = content
    .map((block) => {
      const record = objectValue(block);
      return record?.type === 'text' && typeof record.text === 'string' ? record.text : undefined;
    })
    .filter((entry): entry is string => entry !== undefined)
    .join('\n');
  return backgroundTaskCompletion(text);
}
