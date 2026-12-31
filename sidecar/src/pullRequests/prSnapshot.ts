import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { promisify } from 'node:util';
import { z } from 'zod';

import { canonicalPrUrl, githubPrUrl } from '@droidex/protocol';

const execFileAsync = promisify(execFile);

const reading = z.object({
  headRefOid: z.string().optional(),
  baseRefName: z.string().optional(),
  headRefName: z.string().optional(),
  headRepository: z.object({ name: z.string() }).nullish(),
  headRepositoryOwner: z.object({ login: z.string() }).nullish(),
  isCrossRepository: z.boolean().optional(),
  author: z.object({ login: z.string() }).nullish(),
  number: z.number().int().optional(),
  url: z.string().min(1).optional(),
  title: z.string().optional(),
  createdAt: z.string().optional(),
  state: z.enum(['OPEN', 'MERGED', 'CLOSED']),
  isDraft: z.boolean().optional(),
  mergeable: z.enum(['MERGEABLE', 'CONFLICTING', 'UNKNOWN']).optional(),
  mergeStateStatus: z.string().optional(),
  reviewDecision: z.string().nullable(),
  reviewRequests: z.array(z.unknown()).optional(),
  statusCheckRollup: z.array(
    z.union([
      z.object({
        name: z.string().optional(),
        workflowName: z.string().nullish(),
        startedAt: z.string().nullish(),
        completedAt: z.string().nullish(),
        detailsUrl: z.string().nullish(),
        status: z.string(),
        conclusion: z.string().nullable(),
      }),
      z.object({
        context: z.string().optional(),
        targetUrl: z.string().nullish(),
        startedAt: z.string().nullish(),
        state: z.string(),
      }),
    ]),
  ),
});

export const FAILED = new Set([
  'FAILURE',
  'ERROR',
  'TIMED_OUT',
  'CANCELLED',
  'ACTION_REQUIRED',
  'STARTUP_FAILURE',
]);
export const PENDING = new Set(['PENDING', 'EXPECTED']);

export function readPullRequest(json: string) {
  const {
    headRefOid,
    author,
    state,
    reviewDecision,
    statusCheckRollup,
    number,
    url,
    isDraft,
    mergeable,
  } = reading.parse(JSON.parse(json));
  const { counts, checks } = rollup(statusCheckRollup);
  const summary = { status: 'ok' as const, state, checks, review: reviewDecision ?? '' };
  if (number === undefined || url === undefined || isDraft === undefined || mergeable === undefined)
    return summary;
  return {
    ...summary,
    number,
    url: githubPrUrl.test(url) ? canonicalPrUrl(url) : url,
    isDraft,
    mergeable,
    counts,
    ...(headRefOid ? { headRefOid, author: author?.login } : {}),
  };
}
function rollup(statusCheckRollup: z.infer<typeof reading>['statusCheckRollup']) {
  const failures: FailedCheck[] = [];
  const waiting: string[] = [];
  let checksMovedAt = 0;
  const counts = { passed: 0, failed: 0, pending: 0, failing: new Array<string>() };
  type Check = (typeof statusCheckRollup)[number];
  const latest = new Map<string, Check>();
  const started = (c: Check) => {
    const raw = 'status' in c ? (c.startedAt ?? '') : '';
    return raw.startsWith('0001-01-01') ? '' : raw;
  };
  const undatedRun = (c: Check) => 'status' in c && c.status !== 'COMPLETED' && !started(c);
  for (const check of statusCheckRollup) {
    if (!('state' in check ? check.context : check.name)) {
      latest.set(String(latest.size), check);
      continue;
    }
    const identity = JSON.stringify(
      'state' in check
        ? ['status', check.context]
        : ['check', check.workflowName ?? '', check.name],
    );
    const prior = latest.get(identity);
    if (!prior || undatedRun(check) || (!undatedRun(prior) && started(check) >= started(prior)))
      latest.set(identity, check);
  }
  for (const check of latest.values()) {
    const result = outcome(check);
    checksMovedAt = Math.max(
      checksMovedAt,
      timestamp(check.startedAt),
      'status' in check ? timestamp(check.completedAt) : 0,
    );
    if (FAILED.has(result)) {
      counts.failed++;
      const name = 'state' in check ? check.context : check.name;
      failures.push({
        name: name ?? 'Unnamed check',
        ...('status' in check && check.workflowName ? { workflowName: check.workflowName } : {}),
        conclusion: result,
        detailsUrl: ('state' in check ? check.targetUrl : check.detailsUrl) ?? undefined,
      });
      if (name && counts.failing.length < 10) counts.failing.push(name);
    } else if (PENDING.has(result)) {
      counts.pending++;
      waiting.push(('state' in check ? check.context : check.name) ?? 'Unnamed check');
    } else counts.passed++;
  }
  let checks: 'passed' | 'pending' | 'failed' = 'passed';
  if (counts.failed) checks = 'failed';
  else if (counts.pending) checks = 'pending';
  return { counts, checks, failures, waiting, checksMovedAt };
}

/** GitHub writes a check that has not started or finished as year 1. */
export function timestamp(value: string | null | undefined): number {
  return Math.max(0, Date.parse(value ?? '') || 0);
}

/** A check run reports a conclusion once completed; a status context reports its state directly. */
function outcome(check: z.infer<typeof reading>['statusCheckRollup'][number]): string {
  if ('state' in check) return check.state;
  return check.status === 'COMPLETED' ? (check.conclusion ?? 'FAILURE') : 'PENDING';
}

export function ghFailure(error: unknown): 'no-gh' | 'signed-out' | 'no-pr' | undefined {
  if (!(error instanceof Error)) return undefined;
  if ('code' in error && error.code === 'ENOENT') return 'no-gh';
  const stderr = 'stderr' in error ? String(error.stderr) : '';
  if (/gh auth login|not logged in|bad credentials|HTTP 401/i.test(stderr)) return 'signed-out';
  if (
    /no pull requests? found|no pull requests? for branch|could not resolve to a pullrequest/i.test(
      stderr,
    )
  )
    return 'no-pr';
  return undefined;
}
export type GhRunner = (args: string[], cwd?: string, signal?: AbortSignal) => Promise<string>;
export function ghRunner(binary = 'gh'): GhRunner {
  return async (args, cwd, signal) =>
    (
      await execFileAsync(binary, args, {
        cwd,
        signal,
        timeout: 30000,
        maxBuffer: 8 * 1024 * 1024,
        env: { ...process.env, GH_PROMPT_DISABLED: '1' },
      })
    ).stdout;
}
export function viewPr(run: GhRunner, target?: string, cwd?: string, signal?: AbortSignal) {
  signal?.throwIfAborted();
  return run(
    [
      'pr',
      'view',
      ...(target ? [target] : []),
      '--json',
      'number,url,title,createdAt,state,isDraft,mergeable,mergeStateStatus,reviewDecision,reviewRequests,statusCheckRollup,author,headRefOid,baseRefName,headRefName,headRepository,headRepositoryOwner,isCrossRepository',
    ],
    cwd,
    signal,
  );
}
const author = z
  .object({ login: z.string() })
  .nullable()
  .transform((a) => a?.login ?? '');
const fullReading = reading.extend({
  number: z.number().int().positive(),
  url: z.string().regex(githubPrUrl).transform(canonicalPrUrl),
  headRefOid: z.string().min(1),
  isDraft: z.boolean(),
  mergeable: z.enum(['MERGEABLE', 'CONFLICTING', 'UNKNOWN']),
  author,
});
const comment = z
  .object({
    id: z.string(),
    author: z.object({ login: z.string(), __typename: z.string() }).nullable(),
    authorAssociation: z.string(),
    body: z.string(),
    updatedAt: z.string(),
  })
  .transform(({ author, authorAssociation, ...said }) => ({
    ...said,
    // GitHub's own name for an account that was deleted.
    author: author?.login ?? 'ghost',
    role: author?.__typename === 'Bot' ? 'APP' : authorAssociation,
  }));
const pageInfo = z
  .object({ hasPreviousPage: z.boolean(), startCursor: z.string().nullable() })
  .optional();
const conversation = z.object({
  data: z.object({
    repository: z.object({
      pullRequest: z.object({
        commits: z
          .object({
            nodes: z.array(z.object({ commit: z.object({ committedDate: z.string() }) })),
          })
          .optional(),
        comments: z.object({ pageInfo, nodes: z.array(comment) }),
        reviews: z.object({
          pageInfo,
          nodes: z.array(comment.and(z.object({ state: z.string() }))),
        }),
        reviewThreads: z.object({
          pageInfo,
          nodes: z.array(
            z.object({
              id: z.string(),
              isResolved: z.boolean(),
              isOutdated: z.boolean(),
              path: z.string(),
              line: z.number().nullable(),
              comments: z.object({ nodes: z.array(comment) }),
            }),
          ),
        }),
      }),
    }),
  }),
});
const query = `query($owner:String!,$repo:String!,$number:Int!,$comments:String,$reviews:String,$reviewThreads:String){
 repository(owner:$owner,name:$repo){pullRequest(number:$number){
 commits(last:1){nodes{commit{committedDate}}}
 comments(last:100,before:$comments){pageInfo{hasPreviousPage startCursor} nodes{id author{login __typename} authorAssociation body updatedAt}}
 reviews(last:100,before:$reviews){pageInfo{hasPreviousPage startCursor} nodes{id author{login __typename} authorAssociation state body updatedAt}}
 reviewThreads(last:100,before:$reviewThreads){pageInfo{hasPreviousPage startCursor} nodes{id isResolved isOutdated path line comments(last:20){nodes{id author{login __typename} authorAssociation body updatedAt}}}}
 }}}`;

export interface FailedCheck {
  workflowName?: string;
  name: string;
  conclusion: string;
  detailsUrl?: string;
  log?: string;
}

// Snapshots stay in memory while a PR is watched, and a prompt quotes only an excerpt.
const EXCERPT_CHARS = 600;

/** CodeRabbit's status board, which it rewrites in place; what it finds comes as reviews and threads. */
const STATUS_COMMENT = 'auto-generated comment: summarize by coderabbit.ai';

export async function readPrSnapshot(run: GhRunner, url: string, signal?: AbortSignal) {
  const json = await viewPr(run, url, undefined, signal);
  const pr = await enrichPr(run, undefined, json, signal);
  for (const said of [...pr.comments, ...pr.reviews, ...pr.threads])
    said.body = said.body.slice(0, EXCERPT_CHARS);
  return pr;
}

/** What `gh pr view` says of a PR on its own, without its conversation. */
function facts(json: string) {
  const { statusCheckRollup, headRepository, headRepositoryOwner, ...metadata } = fullReading.parse(
    JSON.parse(json),
  );
  // A fork that was deleted leaves its PR without a head repository.
  const headRepo =
    headRepository && headRepositoryOwner
      ? `github.com/${headRepositoryOwner.login}/${headRepository.name}`.toLowerCase()
      : undefined;
  return { ...metadata, headRepo, ...rollup(statusCheckRollup) };
}

export async function readPrFacts(run: GhRunner, url: string, signal?: AbortSignal) {
  return facts(await viewPr(run, url, undefined, signal));
}

export async function enrichPr(
  run: GhRunner,
  cwd: string | undefined,
  json: string,
  signal?: AbortSignal,
) {
  const snapshot = facts(json);
  if (snapshot.state !== 'OPEN')
    return {
      ...snapshot,
      headCommittedAt: 0,
      lastReviewAt: 0,
      comments: [],
      reviews: [],
      threads: [],
    };
  const { hostname, pathname } = new URL(snapshot.url);
  const [, owner, repo] = pathname.split('/');
  type Page = z.infer<typeof conversation>['data']['repository']['pullRequest'];
  const comments: Page['comments']['nodes'] = [];
  const reviews: Page['reviews']['nodes'] = [];
  const reviewThreads: Page['reviewThreads']['nodes'] = [];
  let headCommittedAt = 0;
  const cursors = new Map<keyof Page, string>();
  for (let page = 0; page < 5; page++) {
    signal?.throwIfAborted();
    const json = await run(
      [
        'api',
        'graphql',
        '--hostname',
        hostname,
        '-f',
        `query=${query}`,
        '-f',
        `owner=${owner}`,
        '-f',
        `repo=${repo}`,
        '-F',
        `number=${String(snapshot.number)}`,
        ...Array.from(cursors, ([key, cursor]) => ['-f', `${key}=${cursor}`]).flat(),
      ],
      cwd,
      signal,
    );
    const data = conversation.parse(JSON.parse(json)).data.repository.pullRequest;
    headCommittedAt = timestamp(data.commits?.nodes.at(-1)?.commit.committedDate);
    for (const key of ['comments', 'reviews', 'reviewThreads'] as const) {
      if (page && !cursors.has(key)) continue;
      if (key === 'comments') comments.push(...data.comments.nodes);
      else if (key === 'reviews') reviews.push(...data.reviews.nodes);
      else reviewThreads.push(...data.reviewThreads.nodes);
      const info = data[key].pageInfo;
      if (info?.hasPreviousPage && info.startCursor) cursors.set(key, info.startCursor);
      else cursors.delete(key);
    }
    if (!cursors.size) break;
  }
  const other = (c: z.infer<typeof comment>) =>
    c.author.toLowerCase() !== snapshot.author.toLowerCase() && !!c.body.trim();
  const threads = reviewThreads
    .filter((t) => !t.isResolved && !t.isOutdated)
    .flatMap((t) =>
      t.comments.nodes.filter(other).map(({ id, ...c }) => ({
        ...c,
        threadId: t.id,
        path: t.path,
        line: t.line,
        commentId: id,
      })),
    );
  return {
    ...snapshot,
    headCommittedAt,
    // An approval can have no text to quote and still be part of a burst of reviews.
    lastReviewAt: Math.max(0, ...reviews.map((review) => timestamp(review.updatedAt))),
    comments: comments.filter((c) => other(c) && !c.body.includes(STATUS_COMMENT)),
    reviews: reviews.filter(
      (c) => other(c) && (c.state === 'CHANGES_REQUESTED' || c.state === 'COMMENTED'),
    ),
    threads,
  };
}
export type PrSnapshot = Awaited<ReturnType<typeof readPrSnapshot>>;

/** What GitHub says of a PR whose branch is out of date, or that its rules still hold back. */
const HELD_BACK = new Set(['BEHIND', 'BLOCKED']);

/** Whether the PR could be merged now, its checks aside. */
export function isMergeable(pr: PrSnapshot): boolean {
  return (
    pr.state === 'OPEN' &&
    !pr.isDraft &&
    pr.mergeable === 'MERGEABLE' &&
    !HELD_BACK.has(pr.mergeStateStatus ?? '') &&
    pr.threads.length === 0 &&
    (!pr.reviewDecision || pr.reviewDecision === 'APPROVED')
  );
}

const PROBE_BATCH = 50;
// A rerun can end with the same counts, so each check's own id tells it apart.
const PROBE = `fragment Probe on PullRequest{
 state isDraft headRefOid baseRefName updatedAt mergeable mergeStateStatus reviewDecision
 reviewThreads(last:100){nodes{isResolved isOutdated}}
 commits(last:1){nodes{commit{statusCheckRollup{state contexts(last:100){
 checkRunCountsByState{state count} statusContextCountsByState{state count}
 nodes{...on CheckRun{databaseId} ...on StatusContext{createdAt}}}}}}}
 }`;
const probed = z.object({
  data: z.record(
    z
      .object({
        pullRequest: z
          .object({ mergeable: z.string(), mergeStateStatus: z.string().optional() })
          .passthrough()
          .nullable(),
      })
      .nullable(),
  ),
});

/**
 * One request for every watched PR: a fingerprint by URL that changes whenever
 * a full read would say something new. A PR GitHub could not answer for is left out.
 */
export async function probePrs(run: GhRunner, urls: readonly string[], signal?: AbortSignal) {
  const probes = new Map<string, string>();
  for (let from = 0; from < urls.length; from += PROBE_BATCH) {
    const batch = urls.slice(from, from + PROBE_BATCH);
    const fields = batch.map((url, index) => {
      const [, owner, repo, , number] = new URL(url).pathname.split('/');
      return `p${String(index)}:repository(owner:"${owner}",name:"${repo}"){pullRequest(number:${number}){...Probe}}`;
    });
    const { data } = probed.parse(
      JSON.parse(await runPartial(run, `query{${fields.join(' ')}} ${PROBE}`, signal)),
    );
    batch.forEach((url, index) => {
      const pr = data[`p${String(index)}`]?.pullRequest;
      // GitHub works out mergeability late, so only what stops a merge is a change.
      if (!pr) return;
      const read = JSON.stringify({
        ...pr,
        mergeable: pr.mergeable === 'CONFLICTING',
        mergeStateStatus: HELD_BACK.has(pr.mergeStateStatus ?? ''),
      });
      probes.set(url, createHash('sha1').update(read).digest('base64'));
    });
  }
  return probes;
}

/** gh fails when any one PR cannot be read, and still prints the others. */
async function runPartial(run: GhRunner, query: string, signal?: AbortSignal): Promise<string> {
  try {
    return await run(['api', 'graphql', '-f', `query=${query}`], undefined, signal);
  } catch (error) {
    if (error instanceof Error && 'stdout' in error && typeof error.stdout === 'string') {
      if (error.stdout.startsWith('{"data":{')) return error.stdout;
    }
    throw error;
  }
}

export async function attachFailureLogs(
  run: GhRunner,
  cwd: string | undefined,
  url: string,
  checks: FailedCheck[],
  signal?: AbortSignal,
) {
  const repo = new URL(url).pathname.split('/').slice(1, 3).join('/');
  const seen = new Set<string>();
  let remaining = 4096;
  for (const check of checks) {
    const id = check.detailsUrl?.match(
      /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/actions\/runs\/(\d+)(?:[/?#]|$)/i,
    );
    if (id?.[1].toLowerCase() !== repo.toLowerCase() || seen.has(id[2])) continue;
    if (!remaining || seen.size >= 3) break;
    seen.add(id[2]);
    signal?.throwIfAborted();
    try {
      const log = await run(['run', 'view', id[2], '--log-failed', '--repo', repo], cwd, signal);
      const excerpt = Buffer.from(log.trim())
        .subarray(-remaining)
        .toString()
        .replace(/^\uFFFD+/, '');
      check.log = excerpt;
      remaining -= Buffer.byteLength(excerpt);
    } catch {
      // Logs expire and may require separate Actions access. The failed check still counts.
    }
  }
}

/** Whom the owner let in, of whom some may only read. */
const INVITED = new Set(['MEMBER', 'COLLABORATOR']);

/** Who of these authors cannot push to the PR's repository. An app is there because the owner installed it. */
export async function outsidersOf(
  run: GhRunner,
  url: string,
  said: readonly { author: string; role: string }[],
  signal?: AbortSignal,
): Promise<string[]> {
  const repo = new URL(url).pathname.split('/').slice(1, 3).join('/');
  const roles = new Map(said.map(({ author, role }) => [author, role]));
  const found = await Promise.all(
    Array.from(roles, async ([login, role]) => {
      if (role === 'OWNER' || role === 'APP') return [];
      if (!INVITED.has(role)) return [login];
      try {
        const path = `repos/${repo}/collaborators/${login}/permission`;
        const json = await run(['api', path], undefined, signal);
        const { permission } = z.object({ permission: z.string() }).parse(JSON.parse(json));
        return permission === 'admin' || permission === 'write' ? [] : [login];
      } catch (error) {
        // GitHub answers only those who can push themselves, so then the invitation has to do.
        return /must have push access/i.test(whatItSaid(error)) ? [] : [login];
      }
    }),
  );
  return found.flat();
}

const MAX_ERROR_CHARS = 2_000;

/** What the program printed as it failed, which says more than its command line. */
export function whatItSaid(error: unknown): string {
  const { stderr, stdout, message } = error as { stderr?: string; stdout?: string } & Error;
  const said = [stderr, stdout, message].map((text) => text?.trim()).find(Boolean) ?? 'It failed.';
  return said.slice(0, MAX_ERROR_CHARS);
}

export function pollError(error: unknown): string {
  switch (ghFailure(error)) {
    case 'no-gh':
      return 'Install the GitHub CLI (gh) to check this PR.';
    case 'signed-out':
      return 'Sign in with gh auth login to check this PR.';
    case 'no-pr':
      return 'No pull request found for this branch.';
  }
  if (error instanceof Error && 'stderr' in error && /rate limit/i.test(String(error.stderr)))
    return 'GitHub rate limit reached. Retrying later.';
  return 'Could not read this PR from GitHub. Retrying later.';
}
