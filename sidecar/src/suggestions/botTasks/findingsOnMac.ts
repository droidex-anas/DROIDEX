import type { Automation } from '@droidex/protocol';
import { worktrees } from '../../../../electron/gitWorktrees.cjs';
import { git } from '../../gitWorktrees.js';
import { pathWithin } from '../../filesystemPaths.js';
import { mayHoldSecret } from '../tasks/taskSignals.js';
import { few, finding, lines, quoted, type Finding } from './findings.js';

export const AUTOMATIONS_KEY = 'found:automations';
export const WORKTREES_KEY = 'found:worktrees';

const ERROR_READ = 300;
/** One or two finished worktrees are no chore yet. */
const WORTH_CLEARING = 3;
/** Far enough back to know a branch that was only just made from the default one. */
const COMMITS_READ = 2_000;

/** Automations of a repository whose last run failed. */
export function failedAutomations(automations: readonly Automation[]): Finding | undefined {
  const on = automations.filter(({ enabled }) => enabled);
  return finding({
    key: AUTOMATIONS_KEY,
    kind: 'automation',
    items: on.filter(({ lastRunStatus }) => lastRunStatus === 'failed'),
    standing: on.filter(({ lastRunStatus }) => lastRunStatus !== 'completed').map(({ id }) => id),
    weight: 75,
    isUrgent: true,
    words: (failed) => ({
      title:
        failed.length === 1
          ? `Find out why ${quoted(failed[0].title)} failed`
          : `Look into ${String(failed.length)} automations that failed`,
      why:
        failed.length === 1
          ? 'The last run of this automation failed'
          : few(failed.map(({ title }) => title)),
      outline: {
        summary:
          'I’ll read the run that failed, fix the cause and run it once more. If it needs something from you, such as signing in, I’ll say so in a line.',
        steps: [
          'Read the chat of the failed run',
          'Find the cause',
          'Fix it',
          'Run it once to be sure',
        ],
      },
      sources: failed.flatMap(({ title, lastAppSessionId }) =>
        lastAppSessionId ? [{ label: title, chat: lastAppSessionId }] : [],
      ),
      brief: [
        `The last run of these automations of the user failed:\n${lines(failed.map(described))}`,
        'Goal: the next run works, or the user knows what it needs from them.',
        'Read the chat of the failed run and find the cause: a sign-in, a limit, a missing folder, or the prompt itself. Fix what lies in the repository or in the automation, then run it once to be sure. What only the user can do, such as signing in, tell them in one line.',
      ].join('\n\n'),
    }),
  });
}

function described({ title, id, lastAppSessionId, lastRunError }: Automation): string {
  const error = lastRunError?.replace(/\s+/g, ' ').slice(0, ERROR_READ);
  return [
    `${quoted(title)} (${id})`,
    ...(lastAppSessionId ? [`ran in chat ${lastAppSessionId}`] : []),
    ...(error && !mayHoldSecret(error) ? [`said: ${error}`] : []),
  ].join(', ');
}

/** Worktrees whose branch is merged and that no chat in `inUse` works in. */
export async function finishedWorktrees(
  workspace: string,
  branch: string,
  inUse: readonly string[],
): Promise<Finding | undefined> {
  const target = `refs/remotes/origin/${branch}`;
  const [all, merged, own] = await Promise.all([
    worktrees(workspace, { live: true }),
    git(workspace, ['branch', `--merged=${target}`, '--format=%(refname:short)']),
    git(workspace, ['rev-list', '--first-parent', `--max-count=${String(COMMITS_READ)}`, target]),
  ]);
  const mergedBranches = new Set(merged.split('\n'));
  // Cut as short as `worktrees` gives them.
  const ownCommits = new Set(own.split('\n').map((oid) => oid.slice(0, 12)));
  const finished = all
    .filter(
      ({ path, head, branch: name, locked, isMain }) =>
        name !== null &&
        mergedBranches.has(name) &&
        // A branch that stands on one of the target's own commits has no work of its own yet.
        !ownCommits.has(head) &&
        !locked &&
        !isMain &&
        !inUse.some((cwd) => pathWithin(path, cwd)),
    )
    .map(({ path }) => ({ id: path }));
  return finding({
    key: WORKTREES_KEY,
    kind: 'tidy',
    items: finished.length >= WORTH_CLEARING ? finished : [],
    standing: finished.map(({ id }) => id),
    weight: 20,
    isUrgent: false,
    words: (left) => ({
      title:
        left.length === 1
          ? 'Clear away a finished worktree'
          : `Clear away ${String(left.length)} finished worktrees`,
      why: `Their work is in ${branch}, and no chat uses them`,
      outline: {
        summary:
          'I’ll check them for work that was never committed, then show you what I’d remove and how much space it frees. Nothing goes before you say yes.',
        steps: [
          'Look for changes that are not committed',
          'Show you the list and the space it frees',
          'Remove what you say yes to',
        ],
      },
      sources: [],
      brief: [
        `The branches of these worktrees are merged into ${branch}:\n${lines(left.map(({ id }) => id))}`,
        'Goal: the ones nobody needs are gone, and no work is lost.',
        'Check each for changes that are not committed, files Git does not track, and anything that still runs in it. Keep every one that has any. Show the user the list of what you would remove and how much space it frees, and remove nothing before they say yes. Leave the branches.',
      ].join('\n\n'),
    }),
  });
}
