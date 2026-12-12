import type { SessionSummary } from '@droidex/protocol';
import { isSideChat } from './sideChats';

// The sidebar, its search and its counts list only the chats the user runs.
// A side chat lives beside its source, and a Project worker is run by the
// Project's lead, so neither is listed.
export function isListedChat(session: SessionSummary): boolean {
  return !isSideChat(session) && (!session.projectTools || session.projectTools === 'lead-1');
}
