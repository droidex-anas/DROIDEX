import type { Autonomy } from '@droidex/protocol';

/**
 * A Claude Code or Codex CLI outside DROIDEX, acting through the endpoint's
 * /sessions path. `cap` is the highest autonomy the user lets it start or
 * reach a chat at; its name is the one main's client record gives.
 */
export interface OutsideCaller {
  clientId: string;
  name: string;
  cap: Autonomy;
}

/** Who calls a session tool: a chat in DROIDEX, by its appSessionId, or an outside agent. */
export type SessionCaller = string | OutsideCaller;

/** How chats and notices name an outside agent. */
export function outsideName(caller: OutsideCaller): string {
  return `${caller.name} outside DROIDEX`;
}
