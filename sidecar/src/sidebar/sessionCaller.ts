import type { Autonomy, SessionSummary } from '@droidex/protocol';

/**
 * A Claude Code or Codex CLI outside DROIDEX, acting through the endpoint's
 * /sessions path; its name is the one main's client record gives.
 */
export interface OutsideCaller {
  clientId: string;
  name: string;
  /**
   * The highest autonomy the user lets it start or reach a chat at, read as
   * the user sets it, so work still waiting when they lower or take it away
   * does not go ahead. Undefined once it may not use chats at all.
   */
  cap(): Autonomy | undefined;
}

/** Who calls a session tool: a chat in DROIDEX, by its appSessionId, or an outside agent. */
export type SessionCaller = string | OutsideCaller;

/** A teammate's level is the user's own setting, so the chat that started it always reaches it. */
export function isOwnTeammate(chat: SessionSummary | undefined, caller: string): boolean {
  const starter = chat?.teammate && chat.startedBy;
  return starter?.by === 'chat' && starter.appSessionId === caller;
}

/** How chats and notices name an outside agent. */
export function outsideName(caller: Pick<OutsideCaller, 'name'>): string {
  return `${caller.name} outside DROIDEX`;
}

export function noChatAccess(caller: Pick<OutsideCaller, 'name'>): string {
  return `The user hasn't let ${caller.name} use DROIDEX chats. They can allow it in Settings → Passwords & keys → Agents outside DROIDEX.`;
}
