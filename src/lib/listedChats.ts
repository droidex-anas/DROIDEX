import type { SessionSummary } from '@droidex/protocol';
import { isSideChat } from './sideChats';

// The sidebar, its search and its counts list only the chats the user runs.
// A side chat lives beside its source, and a Project's lead and workers live
// in its Project, so none is listed.
export function isListedChat(session: SessionSummary): boolean {
  return !isSideChat(session) && !session.projectTools && !session.projectThread;
}

/** A Project's lead, whichever version of the lead's tools it started with. */
export function isProjectLead(session: SessionSummary): boolean {
  return session.projectTools?.startsWith('lead-') === true;
}

/** A Project's worker, whichever version of the worker's tools it started with. */
export function isProjectWorker(session: SessionSummary | undefined): boolean {
  return session?.projectTools?.startsWith('worker-') === true;
}
