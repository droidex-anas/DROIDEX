// Turn-finished notifications: when a session stops generating, show a card in
// the window, or an OS banner (snippet + optional sound) while the window is in
// the background. Settings persist in localStorage.

import type { SessionSummary, TranscriptEvent } from '@droidex/protocol';
import { classifyEvent } from './transcript';
import { sessionIsLive } from './sessions';
import { resetLabel } from './usageLimit';
import { getLocalStorage } from './localStorage';
import { isListedChat, isProjectLead } from './listedChats';

export interface FinishNotificationSettings {
  /** An OS banner while DROIDEX is in the background. */
  enabled: boolean;
  /** A card in the window while DROIDEX is in the foreground. */
  inApp: boolean;
  playSound: boolean;
  /** Also raise the banner for the chat left open. */
  notifyActiveSession: boolean;
}

export const DEFAULT_FINISH_NOTIFICATION_SETTINGS: FinishNotificationSettings = {
  enabled: true,
  inApp: true,
  playSound: true,
  notifyActiveSession: true,
};

const STORAGE_KEY = 'droid-finish-notifications-v1';
const NOTIFICATION_SNIPPET_MAX = 160;

export function normalizeFinishNotificationSettings(value: unknown): FinishNotificationSettings {
  const base = { ...DEFAULT_FINISH_NOTIFICATION_SETTINGS };
  if (!value || typeof value !== 'object') return base;
  const raw = value as Record<string, unknown>;
  return {
    enabled: typeof raw.enabled === 'boolean' ? raw.enabled : base.enabled,
    // Someone who had turned notifications off before cards existed gets none.
    inApp: typeof raw.inApp === 'boolean' ? raw.inApp : raw.enabled !== false,
    playSound: typeof raw.playSound === 'boolean' ? raw.playSound : base.playSound,
    notifyActiveSession:
      typeof raw.notifyActiveSession === 'boolean'
        ? raw.notifyActiveSession
        : base.notifyActiveSession,
  };
}

export function loadFinishNotificationSettings(): FinishNotificationSettings {
  try {
    const raw = getLocalStorage()?.getItem(STORAGE_KEY);
    if (!raw) return { ...DEFAULT_FINISH_NOTIFICATION_SETTINGS };
    return normalizeFinishNotificationSettings(JSON.parse(raw) as unknown);
  } catch {
    return { ...DEFAULT_FINISH_NOTIFICATION_SETTINGS };
  }
}

export function saveFinishNotificationSettings(
  settings: FinishNotificationSettings,
): FinishNotificationSettings {
  const next = normalizeFinishNotificationSettings(settings);
  try {
    getLocalStorage()?.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    /* ignore */
  }
  return next;
}

/** A reply's opening as plain text: no Markdown marks, one line, capped. */
export function notificationSnippet(text: string, max = NOTIFICATION_SNIPPET_MAX): string {
  const cleaned = text
    .slice(0, max * 10)
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^[ \t]*(?:#{1,6}|[-*>])\s+/gm, '')
    .replace(/\*\*|`+/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return '';
  if (cleaned.length <= max) return cleaned;
  const slice = cleaned.slice(0, max - 1);
  const lastSpace = slice.lastIndexOf(' ');
  const cut = lastSpace > max * 0.6 ? slice.slice(0, lastSpace) : slice;
  return `${cut}…`;
}

/** Latest primary-agent assistant chat text for the notification body. */
export function latestAssistantSnippet(
  events: readonly TranscriptEvent[] | undefined,
  max = NOTIFICATION_SNIPPET_MAX,
): string {
  if (!events || events.length === 0) return '';
  for (let i = events.length - 1; i >= 0; i -= 1) {
    const ev = events[i];
    if (ev.role !== 'primary') continue;
    if (classifyEvent(ev) !== 'assistant_chat') continue;
    const text = typeof ev.text === 'string' ? ev.text : '';
    const snippet = notificationSnippet(text, max);
    if (snippet) return snippet;
  }
  return '';
}

/** Renderer-side foreground check (visibility + focus). */
export function isAppInForeground(
  doc: Pick<Document, 'visibilityState' | 'hasFocus'> | null | undefined = typeof document !==
  'undefined'
    ? document
    : undefined,
): boolean {
  if (!doc) return false;
  if (doc.visibilityState === 'hidden') return false;
  if (typeof doc.hasFocus === 'function') return doc.hasFocus();
  return true;
}

/** Where a chat's news goes, or null where it is not wanted or already on screen. */
export function noticePlace(
  settings: FinishNotificationSettings,
  isActiveSession: boolean,
  appInForeground: boolean,
): 'card' | 'banner' | null {
  if (appInForeground) return settings.inApp && !isActiveSession ? 'card' : null;
  return settings.enabled && (settings.notifyActiveSession || !isActiveSession) ? 'banner' : null;
}

export type FinishNotifyDecision =
  | { kind: 'skip' }
  | { kind: 'card' | 'banner'; title: string; body: string; silent: boolean };

/**
 * Decide how a finished session is announced: a card while the window has focus
 * and the chat is not on screen, a desktop banner while it does not.
 */
export function decideFinishNotification(input: {
  settings: FinishNotificationSettings;
  session: Pick<SessionSummary, 'appSessionId' | 'title' | 'phase' | 'usageLimit'>;
  isActiveSession: boolean;
  assistantSnippet: string;
  appInForeground: boolean;
}): FinishNotifyDecision {
  const { settings, session, isActiveSession, assistantSnippet, appInForeground } = input;
  const kind = noticePlace(settings, isActiveSession, appInForeground);
  if (!kind) return { kind: 'skip' };

  const sessionTitle = session.title.trim() || 'Chat';
  const silent = !settings.playSound;
  if (session.phase !== 'failed')
    return {
      kind,
      title: sessionTitle,
      body: assistantSnippet || 'The model finished its response.',
      silent,
    };
  // A refused turn wrote no answer; the snippet would be an earlier turn's.
  if (session.usageLimit)
    return {
      kind,
      title: sessionTitle,
      body: `Usage limit reached. ${resetLabel(session.usageLimit.resetsAt, Date.now())}`,
      silent,
    };
  return {
    kind,
    title: sessionTitle,
    body: assistantSnippet ? `Failed. ${assistantSnippet}` : 'Failed before finishing its reply.',
    silent,
  };
}

/** Working→idle edges only (never cold history that was idle on first scan). */
export function collectFinishedSessions(input: {
  sessions: Record<string, SessionSummary>;
  previouslyWorking: ReadonlySet<string>;
}): { finished: SessionSummary[]; stillWorking: Set<string> } {
  const stillWorking = new Set<string>();
  const finished: SessionSummary[] = [];
  for (const session of Object.values(input.sessions)) {
    // A banner opens its chat as a tab, or a lead's Project, so it is only for
    // chats the sidebar lists and Project leads; workers report to their lead.
    if (!session.appSessionId) continue;
    if (!isListedChat(session) && !isProjectLead(session)) continue;
    // Same generating rule as the rest of the app (streaming + phase).
    if (sessionIsLive(session)) {
      stillWorking.add(session.appSessionId);
      continue;
    }
    // A plan that waits for the user has not finished; its request says so.
    if (session.phase === 'awaiting_plan_approval' || session.phase === 'awaiting_run_start') {
      continue;
    }
    if (input.previouslyWorking.has(session.appSessionId)) {
      finished.push(session);
    }
  }
  return { finished, stillWorking };
}
