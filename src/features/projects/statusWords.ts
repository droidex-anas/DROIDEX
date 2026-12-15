import type { ProjectTaskView, ProjectView, ProjectWorkerView } from '@droidex/protocol';
import { plainWords } from './projectNames';
import { shownTaskState } from './taskGroups';

/** What the user is waited on for, as the Needs you items ask it. */
export type Waited = 'approval' | 'question' | 'decision';

/** Where a task or a worker stands, in one sentence the panel and the chat both say. */
export interface StatusWords {
  text: string;
  /** Warning only while it waits on the user. */
  tone: 'muted' | 'warning';
  /** An agent is at work, so the words shimmer. */
  live: boolean;
}

const WAITED: Record<Waited, string> = {
  approval: 'Waiting for your approval',
  question: 'Asked you a question',
  decision: 'Waiting for your decision',
};

const QUEUED = 'Queued for a free slot';

const quiet = (text: string): StatusWords => ({ text, tone: 'muted', live: false });
const waiting = (text: string): StatusWords => ({ text, tone: 'warning', live: false });
// The harness shows beside every status, so a working agent's words need not repeat it.
const WORKING: StatusWords = { text: 'Working', tone: 'muted', live: true };

/** A task's sentence: what waits on the user first, then what its workers do. */
export function taskStatus(
  project: ProjectView,
  task: ProjectTaskView,
  waited: Waited | undefined,
): StatusWords {
  if (waited) return waiting(WAITED[waited]);
  const state = shownTaskState(task);
  switch (state) {
    case 'done':
      return quiet(task.resolvedSummary ?? 'Done');
    case 'working':
      return WORKING;
    case 'queued':
      return quiet(QUEUED);
    case 'checking':
      return quiet('The lead is checking the result');
    case 'planned':
      return quiet('Up next');
    case 'waiting on you':
      return waiting('Waiting for you');
    case 'paused':
      return quiet(stuckReport(project, task) ?? 'Paused');
  }
}

export function workerStatus(worker: ProjectWorkerView): StatusWords {
  switch (worker.state) {
    case 'working':
      return WORKING;
    case 'waiting on you':
      return waiting('Waiting for you');
    case 'queued':
      return quiet(QUEUED);
    case 'paused':
      return quiet('Paused');
    case 'done':
      return quiet('Done');
    case 'stopped':
      return quiet('Stopped');
  }
}

/** What held a paused task, when its latest report says it was blocked. */
function stuckReport(project: ProjectView, task: ProjectTaskView): string | undefined {
  const latest = task.workers.reduce<ProjectWorkerView | undefined>(
    (found, worker) =>
      worker.lastReport && (worker.reportedAt ?? 0) >= (found?.reportedAt ?? 0) ? worker : found,
    undefined,
  );
  const words = latest?.lastReport ? plainWords(project, latest.lastReport) : '';
  return /^(?:Blocked|Needs input)\b/.test(words) ? words : undefined;
}
