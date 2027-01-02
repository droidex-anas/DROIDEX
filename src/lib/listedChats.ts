import { teammateOf, type SessionSummary } from '@droidex/protocol';
import { isSideChat } from './sideChats';

// The sidebar, its search and its counts list only the chats the user runs.
// A side chat lives beside its source, a Project's lead and workers live in
// its Project, a teammate's conversation, jobs and helpers on its page, and Bot
// Home and the chats Bot starts live in Bot, so none is listed. Any one Bot mark hides a
// chat, so a restored one missing the rest stays hidden too.
export function isListedChat(session: SessionSummary): boolean {
  return (
    !isSideChat(session) &&
    !session.projectTools &&
    !session.projectThread &&
    session.sessionPurpose !== 'bot' &&
    session.startedBy?.by !== 'bot' &&
    !session.botTools &&
    !teammateOf(session)
  );
}

/** A Project's lead, whichever version of the lead's tools it started with. */
export function isProjectLead(session: SessionSummary): boolean {
  return session.projectTools?.startsWith('lead-') === true;
}

/** A Project's worker, whichever version of the worker's tools it started with. */
export function isProjectWorker(session: SessionSummary | undefined): boolean {
  return session?.projectTools?.startsWith('worker-') === true;
}
