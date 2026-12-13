// Extracts the semantic content of Droid SDK notifications before stream normalization.
import { convertNotificationToStreamMessage } from '@factory/droid-sdk';
import type { ChildSessionSignal } from './subagentSignals.js';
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
  const params =
    notification.params &&
    typeof notification.params === 'object' &&
    !Array.isArray(notification.params)
      ? (notification.params as Record<string, unknown>)
      : undefined;
  if (params && 'notification' in params) return params.notification;
  if ('notification' in notification) return notification.notification;
  return notification;
}

export function extractCompactionNotification(
  notification: Record<string, unknown>,
): CompactionNotification | null {
  const raw = extractNotification(notification);
  if (!raw || typeof raw !== 'object') return null;
  const note = raw as Record<string, unknown>;
  if (note.type === 'droid_working_state_changed' && note.newState === 'compacting_conversation')
    return { kind: 'started', removedCount: 0 };
  if (note.type === 'session_compacted') {
    const summaryId = typeof note.summaryId === 'string' ? note.summaryId : undefined;
    const parsedRemovedCount = Number(note.removedCount ?? 0);
    const removedCount =
      Number.isFinite(parsedRemovedCount) && parsedRemovedCount > 0 ? parsedRemovedCount : 0;
    return {
      kind: 'completed',
      removedCount,
      ...(summaryId ? { summaryId } : {}),
    };
  }
  return null;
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
  if (converted) return [converted];
  return [];
}

export function classifyNotification(
  notification: Record<string, unknown>,
): NotificationClassification {
  const raw = extractNotification(notification);
  const startedChild = childSessionAvailableFrom(raw);
  if (startedChild) return { kind: 'childSession', childSession: startedChild };
  const backgroundTask = backgroundTaskCompletionFrom(raw);
  if (backgroundTask)
    return {
      kind: 'childSession',
      childSession: {
        providerSessionId: backgroundTask.providerSessionId,
        done: true,
        status: backgroundTask.status,
      },
    };
  const sessionTitle = sessionTitleFrom(raw);
  if (sessionTitle) return { kind: 'sessionTitle', sessionTitle };
  const skillActivation = skillActivationFromNotification(raw);
  if (skillActivation) return { kind: 'text', text: skillActivation.message };
  // The SDK conversion retypes this tally as `token_usage_update` and drops
  // `lastCallTokenUsage`, which would make normalize read the cumulative
  // lifetime totals as the current context window. Forward the raw shape so
  // the meter only ever counts the last call.
  if (
    raw &&
    typeof raw === 'object' &&
    !Array.isArray(raw) &&
    (raw as Record<string, unknown>).type === 'session_token_usage_changed'
  )
    return { kind: 'stream', messages: [raw] };
  const converted = convertNotificationToStreamMessage(raw);
  return { kind: 'stream', messages: notificationMessages(converted) };
}

function sessionTitleFrom(raw: unknown): string | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const notification = raw as Record<string, unknown>;
  if (notification.type !== 'session_title_updated') return undefined;
  return str(notification.title);
}

function skillActivationFromNotification(raw: unknown): SkillActivation | undefined {
  const notification = objectValue(raw);
  if (notification?.type !== 'create_message') return undefined;
  const record = objectValue(notification.message);
  if (record?.role !== 'user' || record.visibility !== 'user_only') return undefined;
  const content = record.content;
  if (!Array.isArray(content) || content.length !== 1) return undefined;
  const block = objectValue(content[0]);
  const text = block?.text;
  return typeof text === 'string' ? parseSkillActivation(text) : undefined;
}

// The Droid CLI announces a Task subagent's own session as soon as it starts.
// Without it the child is only known from the Task result, after it finished.
function childSessionAvailableFrom(raw: unknown): ChildSessionSignal | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const notification = raw as Record<string, unknown>;
  if (notification.type !== 'child_session_available') return undefined;
  const providerSessionId = str(notification.childSessionId);
  if (!providerSessionId) return undefined;
  const toolUseId = str(notification.toolUseId);
  const label = str(notification.subagentType) ?? str(notification.description);
  return {
    providerSessionId,
    ...(toolUseId ? { toolUseId } : {}),
    ...(label ? { label } : {}),
  };
}

function backgroundTaskCompletionFrom(raw: unknown): ReturnType<typeof backgroundTaskCompletion> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const notification = raw as Record<string, unknown>;
  if (notification.type !== 'create_message') return undefined;
  const message = notification.message;
  if (!message || typeof message !== 'object' || Array.isArray(message)) return undefined;
  const content = (message as Record<string, unknown>).content;
  if (!Array.isArray(content)) return undefined;
  const text = content
    .filter(
      (block): block is { type: 'text'; text: string } =>
        !!block &&
        typeof block === 'object' &&
        !Array.isArray(block) &&
        (block as Record<string, unknown>).type === 'text' &&
        typeof (block as Record<string, unknown>).text === 'string',
    )
    .map((block) => block.text)
    .join('\n');
  return backgroundTaskCompletion(text);
}
