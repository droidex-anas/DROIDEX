import type { ProjectTaskView, ProjectWorkerView } from '@droidex/protocol';
import type { GlyphStatus } from '../../components/ActivityStatusGlyph';
import { PROVIDER_LABELS } from '../providers/providerIdentity';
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
  /** The sidebar's mark for the same state. */
  glyph: GlyphStatus;
}

const WAITED: Record<Waited, string> = {
  approval: 'Waiting for your approval',
  question: 'Asked you a question',
  decision: 'Waiting for your decision',
};
const WAITED_GLYPH: Record<Waited, GlyphStatus> = {
  approval: 'approval',
  question: 'input',
  decision: 'input',
};

const QUEUED = 'Queued for a free slot';

const quiet = (text: string, glyph: GlyphStatus): StatusWords => ({
  text,
  tone: 'muted',
  live: false,
  glyph,
});
const waiting = (text: string, glyph: GlyphStatus = 'input'): StatusWords => ({
  text,
  tone: 'warning',
  live: false,
  glyph,
});
const working = (text: string): StatusWords => ({
  text,
  tone: 'muted',
  live: true,
  glyph: 'working',
});

/** A task whose answer from the user is on its way, as its card in the lead's chat says too. */
export const SENDING = working('Sending…');
/** A failure the user has answered, which stays open until the lead settles it. */
export const SENT = working('Sent to the lead');

/**
 * A task's sentence: what waits on the user first, then what its workers do.
 * `runner` is its worker with a turn in flight, and `activity` what that worker
 * does now, in the sidebar's words ("Running npm test").
 */
export function taskStatus(
  task: ProjectTaskView,
  waited: Waited | undefined,
  runner: ProjectWorkerView | undefined,
  activity?: string,
): StatusWords {
  if (waited) return waiting(WAITED[waited], WAITED_GLYPH[waited]);
  const state = shownTaskState(task);
  switch (state) {
    case 'done':
      return quiet(task.resolvedSummary ?? 'Done', 'settled');
    case 'working': {
      const worker = runner ?? task.workers.findLast(({ state }) => state === 'working');
      const harness = worker ? ` on ${PROVIDER_LABELS[worker.harness]}` : '';
      return runner
        ? working(`${activity ?? 'Working'}${harness}`)
        : quiet(`Idle${harness}`, 'interrupted');
    }
    case 'queued':
      return quiet(QUEUED, 'queued');
    case 'checking':
      return quiet('The lead is checking the result', 'working');
    case 'planned':
      return quiet('Not started yet', 'ready');
    case 'waiting on you':
      return waiting('Waiting for you');
    case 'paused':
      return quiet(stuckReport(task) ?? 'Paused', 'interrupted');
  }
}

// The worker view names the harness beside it, so a working worker's words need not.
export function workerStatus(worker: ProjectWorkerView, running: boolean): StatusWords {
  switch (worker.state) {
    case 'working':
      return running ? working('Working') : quiet('Idle', 'interrupted');
    case 'waiting on you':
      return waiting('Waiting for you');
    case 'queued':
      return quiet(QUEUED, 'queued');
    case 'paused':
      return quiet('Paused', 'interrupted');
    case 'done':
      return quiet('Done', 'settled');
    case 'stopped':
      return quiet('Stopped', 'interrupted');
  }
}

/** What held a paused task, when its latest report says it was blocked. */
function stuckReport(task: ProjectTaskView): string | undefined {
  const latest = task.workers.reduce<ProjectWorkerView | undefined>(
    (found, worker) =>
      worker.lastReport && (worker.reportedAt ?? 0) >= (found?.reportedAt ?? 0) ? worker : found,
    undefined,
  );
  // The worker's own words, as it wrote them.
  const words = latest?.lastReport ?? '';
  return /^(?:Blocked|Needs input)\b/.test(words) ? words : undefined;
}
