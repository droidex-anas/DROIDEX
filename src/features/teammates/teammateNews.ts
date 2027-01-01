import { automationTeammateId, type AutomationRun, type SessionSummary } from '@droidex/protocol';
import type { AppState } from '../../hooks/useStore';
import { isChatHidden } from '../../lib/chatMetadata';
import { getLocalStorage } from '../../lib/localStorage';
import { sessionAttention, type SessionAttentionKind } from '../../lib/sessionAttention';
import { sessionIsLive, sessionIsUnread } from '../../lib/sessions';
import { chatsByTeammate } from './sessionIndex';

const MET_KEY = 'droid-teammates-met';

/** Whether the user has seen whom they could add. Until then the sidebar says that it is new. */
export const hasMet = (): boolean => getLocalStorage()?.getItem(MET_KEY) === 'yes';

export function rememberMet(): void {
  getLocalStorage()?.setItem(MET_KEY, 'yes');
}

/** One of its automations at work, rather than something another chat asked it for. */
export function isAutomationRun({ teammate, startedBy }: SessionSummary): boolean {
  return teammate !== undefined && !teammate.own && !startedBy;
}

/** It said something that nobody read, here or where it was asked. A turn the user stopped is none. */
export function isUnread(state: AppState, chat: SessionSummary): boolean {
  const id = chat.appSessionId;
  return (
    !chat.stopped &&
    !state.projectFeeds.includes(id) &&
    sessionIsUnread(chat, null, state.sessionLastSeen[id])
  );
}

/** What a teammate is at now: its conversation, when that waits for the work, else the chat at work. */
export function workOf({ sessions, chatMetadata }: AppState, teammateId: string) {
  const chat = chatsByTeammate(sessions, teammateId).find(
    (one) => sessionIsLive(one) && !isChatHidden(chatMetadata[one.appSessionId]),
  );
  const asked = chat?.startedBy;
  const starter = asked?.by === 'chat' && asked.reportBack ? sessions[asked.appSessionId] : null;
  // Cut short or put away, a conversation no longer tells of the job that goes on.
  const isWaiting =
    starter &&
    !starter.stopped &&
    !starter.interruptReason &&
    starter.phase !== 'failed' &&
    !isChatHidden(chatMetadata[starter.appSessionId]);
  return isWaiting ? starter : chat;
}

/** What the list tells of a teammate. */
export function newsOf(state: AppState, teammateId: string) {
  /** The chat it was in last. */
  let latest: SessionSummary | undefined;
  /** What it waits for you with, in any of its chats. */
  let asking: SessionAttentionKind | null = null;
  /** It said something to you that you have not read. What another chat asked for is that chat's. */
  let unread = false;
  for (const chat of chatsByTeammate(state.sessions, teammateId)) {
    const id = chat.appSessionId;
    if (isChatHidden(state.chatMetadata[id])) continue;
    const live = sessionIsLive(chat);
    asking ??= sessionAttention(
      id,
      state.pendingPermissions,
      state.pendingQuestions,
      state.pendingSecrets,
      live,
    );
    if (state.needsYou.some(({ parentAppSessionId }) => parentAppSessionId === id))
      asking ??= 'question';
    if (!chat.teammate) continue;
    if (!latest || chat.updatedAt > latest.updatedAt) latest = chat;
    unread ||= (chat.teammate.own === true || isAutomationRun(chat)) && isUnread(state, chat);
  }
  return { latest, working: workOf(state, teammateId), asking, unread };
}

/** The automations of a teammate that failed before they had a chat, oldest first. */
export function failedStarts(runs: readonly AutomationRun[], teammateId: string): AutomationRun[] {
  return runs
    .filter(
      ({ status, appSessionId, automation }) =>
        status === 'failed' &&
        appSessionId === null &&
        automationTeammateId(automation.target) === teammateId,
    )
    .sort((one, other) => one.requestedAt - other.requestedAt);
}
