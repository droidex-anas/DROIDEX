import type { ChatLaunch } from './sessions.js';

/* The messages ProjectWakeQueue batches and delivers, and the project ledger
   it reads them from. */

export type ThreadWait =
  | { kind: 'slot'; position: number }
  | { kind: 'turn' }
  | { kind: 'start'; position: number };

interface ProjectTodo {
  id: string;
  text: string;
  after?: string;
  dueAt?: number;
  due?: true;
}

export interface ThreadMessage {
  id: string;
  from: string;
  to: string;
  kind: 'result' | 'question' | 'approval' | 'idle' | 'message';
  text: string;
  /** The harness question a routed question carries, which its answers must name. */
  questionId?: string;
  approvalId?: string;
  /** The reply represented by this report, absent when the turn had no reply. */
  replyId?: string;
}

export interface ProjectThreadRecord {
  appSessionId: string;
  /** Set while its own question is waiting on the conversation that owns it. */
  ask?: { requestId: string };
  // The owner is another top-level conversation, not a harness subagent.
  ownerAppSessionId?: string;
  title: string;
  /** Its latest final reply, which a delivered result names to clear `unread`. */
  replyId?: string;
  /** Its latest final reply has not been read or acknowledged by its owner. */
  unread?: true;
  /** Original task until this thread's first turn starts. */
  queuedSpawn?: { phase: 'queued' | 'opening' | 'failed'; input: ChatLaunch; order: number };
}

export interface Project {
  id: string;
  paused: boolean;
  /** Reports to the lead wait until the user continues it. Workers keep running. */
  leadStopped?: true;
  /** A failed lead waits for the user to continue coordination; workers keep running. */
  leadFailed?: true;
  todos: ProjectTodo[];
  threads: ProjectThreadRecord[];
  pending: ThreadMessage[];
  delivery?: { state: 'sending' | 'uncertain'; messages: ThreadMessage[] };
}
