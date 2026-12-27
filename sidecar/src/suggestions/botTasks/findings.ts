import type { BotTaskKind, BotTaskOutline, BotTaskSource } from '@droidex/protocol';
import { shortTitle } from '../tasks/readChatTasks.js';
import type { BranchCommit, OpenPullRequest, RepositoryState } from './repositoryState.js';

/** What one kind of trouble comes to, for as many things as have it. */
export interface Finding {
  /** The same for the same kind of trouble in a repository, whatever has it. */
  key: string;
  kind: BotTaskKind;
  /** What has it now, such as each pull request. The user passes on these, not on the kind. */
  items: string[];
  /** Everything that had it and may again. What the user passed on stays so while it is among these. */
  standing: string[];
  /** The higher, the sooner it is worth doing. */
  weight: number;
  isUrgent: boolean;
  /** In words, for those of its items that are left. */
  describe: (items: readonly string[]) => Described;
}

export interface Described {
  /** An order, since the user gives it to Bot as it reads. */
  title: string;
  /** The fact behind it, in a line. */
  why: string;
  outline: BotTaskOutline;
  sources: BotTaskSource[];
  /** What Bot reads with it. */
  brief: string;
}

const HOUR = 60 * 60 * 1_000;
const DAY = 24 * HOUR;
/** Whoever pushed it may still be at it. */
const RESTED = HOUR;
const OLD = 30 * DAY;
/** Broken this often among the commits read, a branch needs watching more than one more fix. */
const BREAKS_OFTEN = 3;

const listed = (words: readonly string[]): string =>
  new Intl.ListFormat('en', { type: 'conjunction' }).format(words);

export const quoted = (title: string): string => `“${shortTitle(title)}”`;

/** A few of them, and how many more there are. */
export function few(words: readonly string[], shown = 3): string {
  const more = words.length - shown;
  return more > 0 ? `${words.slice(0, shown).join(', ')} and ${String(more)} more` : listed(words);
}

const byName = ({ number, title, url }: OpenPullRequest): string =>
  `#${String(number)} ${quoted(title)}, ${url}`;

const pagesOf = (prs: readonly OpenPullRequest[]): BotTaskSource[] =>
  prs.map(({ number, title, url }) => ({ label: `#${String(number)} ${shortTitle(title)}`, url }));

const commitPage = ({ headline, url }: BranchCommit): BotTaskSource => ({
  label: shortTitle(headline),
  url,
});

export const lines = (items: readonly string[]): string =>
  items.map((item) => `- ${item}`).join('\n');

export const GITHUB_KEYS = [
  'found:broken-branch',
  'found:shaky-branch',
  'found:stuck',
  'found:ready',
  'found:review',
  'found:old',
  'found:security',
] as const;

/** What GitHub shows of a repository that is worth doing now. */
export function findingsOnGitHub(state: RepositoryState, now: number): Finding[] {
  const pullRequests = state.pullRequests.map((pr) => ({ ...pr, id: pr.url }));
  const mine = pullRequests.filter(({ isMine }) => isMine);
  const isOld = ({ updatedAt }: OpenPullRequest) => now - updatedAt > OLD;
  const current = mine.filter((pr) => !pr.isDraft && !isOld(pr));
  const isClean = (pr: OpenPullRequest) =>
    pr.checks === 'passed' && pr.canMergeCleanly && !pr.awaitsAnswer;
  return [
    brokenBranch(state),
    shakyBranch(state),
    stuck(
      current.filter((pr) => troubleOf(pr) !== undefined),
      // Checks that run again may fail again, so only a clean one is out of trouble.
      current.filter((pr) => !isClean(pr)),
    ),
    ready(
      state.canPush
        ? current.filter((pr) => isClean(pr) && !pr.needsApproval && now - pr.updatedAt > RESTED)
        : [],
      current,
    ),
    toReview(pullRequests.filter((pr) => pr.asksMyReview && !pr.isMine && !pr.isDraft)),
    old(mine.filter(isOld)),
    alerts(state),
  ].filter((finding) => finding !== undefined);
}

type NamedPullRequest = OpenPullRequest & { id: string };

const idsOf = (items: readonly { id: string }[]): string[] => items.map(({ id }) => id);

/** The failing commits up to now, newest first, and the last one that passed. */
function lastBreak(commits: readonly BranchCommit[]) {
  const finished = commits.filter(({ checks }) => checks !== undefined);
  const passed = finished.findIndex(({ checks }) => checks === 'passed');
  return {
    failing: finished.slice(0, passed === -1 ? undefined : passed),
    passed: passed === -1 ? undefined : finished[passed],
  };
}

const commitName = ({ oid, headline }: BranchCommit): string =>
  `${oid.slice(0, 9)} ${quoted(headline)}`;

/** The headline of a merge says little more than this. */
const mergedPullRequest = ({ headline }: BranchCommit): string | undefined =>
  /^Merge pull request (#\d+)/.exec(headline)?.[1];

function brokenBranch({ name, branch, commits }: RepositoryState): Finding | undefined {
  const { failing, passed } = lastBreak(commits);
  const first = failing.at(-1);
  if (!first) return undefined;
  return {
    key: 'found:broken-branch',
    kind: 'branch',
    items: [branch],
    standing: [branch],
    weight: 100,
    isUrgent: true,
    describe: () => ({
      title: `Get ${branch} green again`,
      why: `Checks fail since ${mergedPullRequest(first) ?? quoted(first.headline)}`,
      outline: {
        summary:
          'I’ll find what broke it, fix that in a pull request and tell you the cause. If it was only a flaky test, I’ll run it again and say which one.',
        steps: [
          'Read which checks fail and why',
          'Tell a real fault from a flaky test',
          'Fix it in a small pull request',
          'See the checks pass',
        ],
      },
      sources: [commitPage(first)],
      brief: [
        `The checks on ${branch} of ${name} fail.`,
        passed
          ? `The first commit that failed is ${commitName(first)}. The last one that passed is ${commitName(passed)}.`
          : `They fail on each of the last ${String(failing.length)} commits with finished checks, back to ${commitName(first)}.`,
        `Goal: the checks on ${branch} pass again, and the user knows what broke them.`,
        `First read which checks fail on the newest commit and why. Tell a real fault from a flaky test or an outside service. A flaky one is run again and named to the user. A real fault is fixed in a pull request with the smallest change that does it, never by a push to ${branch}, by weakening a test or by skipping a check.`,
      ].join('\n\n'),
    }),
  };
}

/** It passes now, but breaks so often that somebody should look out for it. */
function shakyBranch({ name, branch, commits }: RepositoryState): Finding {
  const finished = commits.filter(({ checks }) => checks !== undefined);
  const failed = finished.filter(({ checks }) => checks === 'failed');
  const broke = failed.length;
  return {
    key: 'found:shaky-branch',
    kind: 'watch',
    items: broke >= BREAKS_OFTEN && finished.at(0)?.checks === 'passed' ? [branch] : [],
    // A user who wants none of this does not want it after the next break either.
    standing: [branch],
    weight: 30,
    isUrgent: false,
    describe: () => ({
      title: `Keep an eye on ${branch} for me`,
      why: `Its checks failed on ${String(broke)} of its last ${String(finished.length)} commits`,
      outline: {
        summary: `I’ll watch ${branch} and tell you within the hour when it breaks, with the cause and a fix to say yes to. You can stop me any time.`,
        steps: [
          `Look at ${branch} again and again`,
          'Find the cause when a commit fails',
          'Tell you and offer the fix',
        ],
      },
      sources: failed.map(commitPage),
      brief: [
        `The checks on ${branch} of ${name} pass now, but they failed on ${String(broke)} of its last ${String(finished.length)} commits.`,
        `Goal: the user hears of the next break within the hour, with its cause, without having to look.`,
        `Look with a time watch that repeats, and speak only when the newest finished commit fails. Then name the commit and the check that failed and say what broke it, and offer the fix. Say once that you are watching, and how to stop it.`,
      ].join('\n\n'),
    }),
  };
}

/** What keeps it from being merged, the first thing to deal with first. */
function troubleOf(pr: OpenPullRequest): 'checks' | 'conflicts' | 'review' | undefined {
  if (pr.hasConflicts) return 'conflicts';
  if (pr.checks === 'failed') return 'checks';
  return pr.awaitsAnswer ? 'review' : undefined;
}

const TROUBLES = {
  checks: {
    order: 'Fix the failing checks on',
    state: 'checks failed',
    step: 'Fix what the checks found',
  },
  conflicts: {
    order: 'Resolve the conflicts in',
    state: 'has conflicts',
    step: 'Resolve the conflicts',
  },
  review: {
    order: 'Answer the review on',
    state: 'has review comments',
    step: 'Answer the review comments',
  },
};

function stuck(
  items: NamedPullRequest[],
  unclean: readonly NamedPullRequest[],
): Finding | undefined {
  return finding({
    key: 'found:stuck',
    kind: 'pullRequest',
    items,
    standing: idsOf(unclean),
    weight: 80,
    isUrgent: true,
    words: (prs) => {
      const troubles = prs.flatMap((pr) => {
        const trouble = troubleOf(pr);
        return trouble ? [{ pr, ...TROUBLES[trouble] }] : [];
      });
      const [{ pr, order }] = troubles;
      return {
        title:
          troubles.length === 1
            ? `${order} ${quoted(pr.title)}`
            : `Unblock ${String(troubles.length)} pull requests`,
        why: few(troubles.map(({ pr: { number }, state }) => `#${String(number)} ${state}`)),
        outline: {
          summary:
            'I’ll clear what is in the way and tell you once it can be merged. The merge stays with you.',
          steps: [
            'See what is needed now',
            ...new Set(troubles.map(({ step }) => step)),
            'Tell you what is ready to merge',
          ],
        },
        sources: pagesOf(prs),
        brief: [
          `These pull requests of the user cannot be merged as they are:\n${lines(troubles.map(({ pr: one, state }) => `${byName(one)}: ${state}`))}`,
          'Goal: each one passes its checks, has no conflicts and has an answer to every review comment.',
          'Look first at what each one needs now, since it may have moved. They do not depend on each other unless one is based on another, so they can be worked on side by side. Fix what a check or a comment is about, not the check. A comment that is wrong gets a reason, not a change. Do not merge them: say which are ready.',
        ].join('\n\n'),
      };
    },
  });
}

function ready(items: NamedPullRequest[], mine: readonly NamedPullRequest[]): Finding | undefined {
  return finding({
    key: 'found:ready',
    kind: 'pullRequest',
    items,
    standing: idsOf(mine),
    weight: 65,
    isUrgent: false,
    words: (prs) => ({
      title:
        prs.length === 1
          ? `Get ${quoted(prs[0].title)} merged`
          : `Go through ${String(prs.length)} pull requests that are ready`,
      why: `${few(prs.map(({ number }) => `#${String(number)}`))} passed all checks`,
      outline: {
        summary:
          'I’ll read what changed and tell you what it does, what it could break and whether I’d merge it. Nothing goes in before you say so.',
        steps: [
          'Read what changed',
          'Tell you what it could break',
          'Merge on your yes',
          'Watch the checks after',
        ],
      },
      sources: pagesOf(prs),
      brief: [
        `These pull requests of the user pass their checks, have no conflicts and no open comments:\n${lines(prs.map(byName))}`,
        'Goal: the user has decided on each, and those they want are merged.',
        'They may have been left open for a reason. Read each one, then tell the user in a line what it does, what it could break and whether you would merge it, and in which order. Merge only what they say yes to, one after another, and look at the checks of the branch before the next.',
      ].join('\n\n'),
    }),
  });
}

function toReview(items: NamedPullRequest[]): Finding | undefined {
  return finding({
    key: 'found:review',
    kind: 'review',
    items,
    standing: idsOf(items),
    weight: 70,
    isUrgent: false,
    words: (prs) => ({
      title:
        prs.length === 1
          ? `Review #${String(prs[0].number)} by ${prs[0].author}`
          : `Review ${String(prs.length)} pull requests`,
      why:
        prs.length === 1
          ? prs[0].title
          : `By ${few([...new Set(prs.map(({ author }) => author))])}`,
      outline: {
        summary:
          'I’ll read the change with the code around it and tell you what it does, what is wrong and whether I’d approve it. Nothing goes on GitHub until you say so.',
        steps: [
          'Read the change and the code around it',
          'Run it where that settles a doubt',
          'Tell you what I’d say, line by line',
          'Post it on your yes',
        ],
      },
      sources: pagesOf(prs),
      brief: [
        `The user was asked to review these pull requests:\n${lines(prs.map((pr) => `${byName(pr)}, by ${pr.author}`))}`,
        'Goal: the user can answer each in a minute.',
        'Read each change with the code around it, and run it where that settles a doubt. Report to the user what it does, what is wrong with the file and line, and whether you would approve it. Post nothing on GitHub until they say so.',
      ].join('\n\n'),
    }),
  });
}

function old(items: NamedPullRequest[]): Finding | undefined {
  return finding({
    key: 'found:old',
    kind: 'tidy',
    items,
    standing: idsOf(items),
    weight: 25,
    isUrgent: false,
    words: (prs) => ({
      title:
        prs.length === 1
          ? `Finish or close ${quoted(prs[0].title)}`
          : `Sort out ${String(prs.length)} old pull requests`,
      why: `Untouched for a month: ${few(prs.map(({ number }) => `#${String(number)}`))}`,
      outline: {
        summary:
          'I’ll find out whether this work is still wanted and tell you what I’d do with it: finish, rebase or close. Nothing changes before you choose.',
        steps: [
          'See what already landed or was replaced',
          'Tell you what I’d do with it',
          'Do what you choose',
        ],
      },
      sources: pagesOf(prs),
      brief: [
        `Nobody has touched these pull requests of the user for a month:\n${lines(prs.map(byName))}`,
        'Goal: each one is either on its way or closed.',
        'Find out for each whether its work is in the default branch by now, is still wanted, or was replaced. Give the user a line on each with what you would do: finish, rebase or close. Close nothing and change nothing until they have chosen.',
      ].join('\n\n'),
    }),
  });
}

const SERIOUS = new Set(['critical', 'high']);

function alerts({ name, alerts: open = [] }: RepositoryState): Finding | undefined {
  const pageOf = (alert: { number: number }) =>
    `https://github.com/${name}/security/dependabot/${String(alert.number)}`;
  const serious = open
    .filter(({ severity }) => SERIOUS.has(severity))
    .map((alert) => ({ ...alert, id: `alert:${String(alert.number)}` }));
  return finding({
    key: 'found:security',
    kind: 'security',
    items: serious,
    standing: idsOf(serious),
    weight: serious.some(({ severity }) => severity === 'critical') ? 90 : 60,
    isUrgent: serious.some(({ severity }) => severity === 'critical'),
    words: (left) => ({
      title:
        left.length === 1
          ? `Fix the security alert for ${left[0].package}`
          : `Fix ${String(left.length)} security alerts`,
      why: `Serious ones in ${few([...new Set(left.map((alert) => alert.package))])}`,
      outline: {
        summary:
          'I’ll take the smallest update that closes what is open, in a pull request, and run the tests. If something can’t be updated, I’ll tell you what to do instead.',
        steps: [
          'See whether the code reaches the weak part',
          'Take the smallest update that closes it',
          'Run the tests',
          'Open a pull request',
        ],
      },
      sources: left.map((alert) => ({
        label: `${alert.package}, ${alert.severity}`,
        url: pageOf(alert),
      })),
      brief: [
        `GitHub has open security alerts for ${name}:\n${lines(left.map((alert) => `${alert.package}, ${alert.severity}, ${pageOf(alert)}`))}`,
        'Goal: none of them is open, and the app still works.',
        'Read each alert and whether the code reaches the weak part. Take the smallest update that closes it, in one pull request when they go together, and run the tests. Say of any that cannot be updated why, and what to do instead. Write nothing about an alert where others can read it.',
      ].join('\n\n'),
    }),
  });
}

/** Keeps each thing's own type for the words. Undefined when nothing had it. */
export function finding<Item extends { id: string }>({
  items,
  words,
  ...found
}: Omit<Finding, 'items' | 'describe'> & {
  items: readonly Item[];
  words: (items: readonly Item[]) => Described;
}): Finding | undefined {
  if (found.standing.length === 0) return undefined;
  return {
    ...found,
    items: idsOf(items),
    describe: (left) => words(items.filter(({ id }) => left.includes(id))),
  };
}
