import type { ChatOrganizationMap } from '@droidex/protocol';
import { organizeChat } from './commands';
import { sidebarPreferences, updateSidebarPreferences } from './sidebarPreferences';

/** Hands the sidecar, once, the chats v1.8.4 kept out of nesting in this window. */
export function carryOverTakenOut(chats: Partial<ChatOrganizationMap>): void {
  const preferences = sidebarPreferences();
  if (preferences.takenOut.length === 0) return;
  for (const id of preferences.takenOut) {
    if (chats[id]?.nestedUnder === undefined) organizeChat(id, { kind: 'nest', under: null });
  }
  updateSidebarPreferences({ ...preferences, takenOut: [] }, 'keep');
}
