import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { z } from 'zod';

import { canonicalPrUrl, githubPrUrl } from '@droidex/protocol';

const execFileAsync = promisify(execFile);

const reading = z.object({
  headRefOid: z.string().optional(),
  headRefName: z.string().optional(),
  author: z.object({ login: z.string() }).nullish(),
  number: z.number().int().optional(),
  url: z.string().min(1).optional(),
  state: z.enum(['OPEN', 'MERGED', 'CLOSED']),
  isDraft: z.boolean().optional(),
  mergeable: z.enum(['MERGEABLE', 'CONFLICTING', 'UNKNOWN']).optional(),
  reviewDecision: z.string().nullable(),
  statusCheckRollup: z.array(
    z.union([
      z.object({
        name: z.string().optional(),
        workflowName: z.string().nullish(),
        startedAt: z.string().nullish(),
        detailsUrl: z.string().nullish(),
        status: z.string(),
        conclusion: z.string().nullable(),
      }),
      z.object({
        context: z.string().optional(),
        targetUrl: z.string().nullish(),
        state: z.string(),
      }),
    ]),
  ),
});

const FAILED = new Set([
  'FAILURE',
  'ERROR',
  'TIMED_OUT',
  'CANCELLED',
  'ACTION_REQUIRED',
  'STARTUP_FAILURE',
]);
const PENDING = new Set(['PENDING', 'EXPECTED']);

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
    } else if (PENDING.has(result)) counts.pending++;
    else counts.passed++;
  }
  let checks: 'passed' | 'pending' | 'failed' = 'passed';
  if (counts.failed) checks = 'failed';
  else if (counts.pending) checks = 'pending';
  return { counts, checks, failures };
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
      'number,url,state,isDraft,mergeable,reviewDecision,statusCheckRollup,author,headRefOid,headRefName',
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
const comment = z.object({ id: z.string(), author, body: z.string(), updatedAt: z.string() });
const pageInfo = z
  .object({ hasPreviousPage: z.boolean(), startCursor: z.string().nullable() })
  .optional();
const conversation = z.object({
  data: z.object({
    repository: z.object({
      pullRequest: z.object({
        comments: z.object({ pageInfo, nodes: z.array(comment) }),
        reviews: z.object({ pageInfo, nodes: z.array(comment.extend({ state: z.string() })) }),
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
 comments(last:100,before:$comments){pageInfo{hasPreviousPage startCursor} nodes{id author{login} body updatedAt}}
 reviews(last:100,before:$reviews){pageInfo{hasPreviousPage startCursor} nodes{id author{login} state body updatedAt}}
 reviewThreads(last:100,before:$reviewThreads){pageInfo{hasPreviousPage startCursor} nodes{id isResolved isOutdated path line comments(last:20){nodes{id author{login} body updatedAt}}}}
 }}}`;

export interface FailedCheck {
  workflowName?: string;
  name: string;
  conclusion: string;
  detailsUrl?: string;
  log?: string;
}
export async function readPrSnapshot(
  run: GhRunner,
  cwd: string,
  target?: string,
  signal?: AbortSignal,
) {
  return enrichPr(run, cwd, await viewPr(run, target, cwd, signal), signal);
}

export async function enrichPr(run: GhRunner, cwd: string, json: string, signal?: AbortSignal) {
  const raw = fullReading.parse(JSON.parse(json));
  const { statusCheckRollup, ...metadata } = raw;
  const snapshot = { ...metadata, ...rollup(statusCheckRollup) };
  if (raw.state !== 'OPEN') return { ...snapshot, comments: [], reviews: [], threads: [] };
  const { hostname, pathname } = new URL(raw.url);
  const [, owner, repo] = pathname.split('/');
  type Page = z.infer<typeof conversation>['data']['repository']['pullRequest'];
  const comments: Page['comments']['nodes'] = [];
  const reviews: Page['reviews']['nodes'] = [];
  const reviewThreads: Page['reviewThreads']['nodes'] = [];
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
        `number=${String(raw.number)}`,
        ...Array.from(cursors, ([key, cursor]) => ['-f', `${key}=${cursor}`]).flat(),
      ],
      cwd,
      signal,
    );
    const data = conversation.parse(JSON.parse(json)).data.repository.pullRequest;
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
    c.author.toLowerCase() !== raw.author.toLowerCase() && !!c.body.trim();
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
    comments: comments.filter(other),
    reviews: reviews.filter(
      (c) => other(c) && (c.state === 'CHANGES_REQUESTED' || c.state === 'COMMENTED'),
    ),
    threads,
  };
}
export type PrSnapshot = Awaited<ReturnType<typeof readPrSnapshot>>;

export async function attachFailureLogs(
  run: GhRunner,
  cwd: string,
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

const requiredCheckSchema = z.object({
  name: z.string().min(1),
  state: z.string(),
  bucket: z.enum(['pass', 'fail', 'pending', 'skipping', 'cancel']),
  workflow: z.string().optional(),
  link: z.string().optional(),
});
const requiredChecksSchema = z.array(requiredCheckSchema);

type RequiredCheck = z.infer<typeof requiredCheckSchema>;

export interface RequiredChecksEvaluation {
  /** 'passed' only when required checks are present and all passed, or when no required checks are configured and the full rollup is non-empty and all passed. */
  status: 'passed' | 'failed' | 'pending' | 'empty' | 'unknown';
  requiredConfigured?: boolean;
  passed: number;
  failed: number;
  pending: number;
  total: number;
  failing: string[];
  missing: string[];
  checks: RequiredCheck[];
  note?: string;
}

function evaluateRollupFallback(counts: PrSnapshot['counts']): RequiredChecksEvaluation {
  const total = counts.passed + counts.failed + counts.pending;
  if (total === 0) {
    return {
      status: 'empty',
      requiredConfigured: false,
      passed: 0,
      failed: 0,
      pending: 0,
      total: 0,
      failing: [],
      missing: [],
      checks: [],
      note: 'no required checks configured; status check rollup is empty',
    };
  }
  const status = counts.failed > 0 ? 'failed' : counts.pending > 0 ? 'pending' : 'passed';
  return {
    status,
    requiredConfigured: false,
    passed: counts.passed,
    failed: counts.failed,
    pending: counts.pending,
    total,
    failing: [...counts.failing],
    missing: [],
    checks: [],
    note: 'no required checks configured',
  };
}

function evaluateRequiredList(
  checks: RequiredCheck[],
  fallbackCounts: PrSnapshot['counts'],
): RequiredChecksEvaluation {
  if (checks.length === 0) return evaluateRollupFallback(fallbackCounts);
  let passed = 0;
  let failed = 0;
  let pending = 0;
  let unrecognized = false;
  const failing: string[] = [];
  const missing: string[] = [];
  for (const check of checks) {
    const upper = check.state.toUpperCase();
    const isFailed = check.bucket === 'fail' || check.bucket === 'cancel' || FAILED.has(upper);
    const isPending =
      !isFailed &&
      (check.bucket === 'pending' ||
        PENDING.has(upper) ||
        upper === 'QUEUED' ||
        upper === 'IN_PROGRESS' ||
        upper === 'WAITING' ||
        upper === 'REQUESTED');
    const isPassed =
      !isFailed && !isPending && (check.bucket === 'pass' || check.bucket === 'skipping');
    if (isFailed) {
      failed += 1;
      if (failing.length < 10) failing.push(check.name);
    } else if (isPending) {
      pending += 1;
      if ((upper === 'EXPECTED' || upper === 'MISSING') && missing.length < 10)
        missing.push(check.name);
    } else if (isPassed) {
      passed += 1;
    } else {
      unrecognized = true;
    }
  }
  const status =
    failed > 0
      ? 'failed'
      : pending > 0
        ? 'pending'
        : !unrecognized && passed > 0 && passed === checks.length
          ? 'passed'
          : 'unknown';
  return {
    status,
    requiredConfigured: true,
    passed,
    failed,
    pending,
    total: checks.length,
    failing,
    missing,
    checks,
  };
}

function unknownChecks(note: string): RequiredChecksEvaluation {
  return {
    status: 'unknown',
    passed: 0,
    failed: 0,
    pending: 0,
    total: 0,
    failing: [],
    missing: [],
    checks: [],
    note,
  };
}

/**
 * Reads required PR checks strictly via `gh pr checks --required`.
 * Empty rollups, missing/pending required checks, and failed reads are never green.
 */
export async function readRequiredChecks(
  run: GhRunner,
  cwd: string | undefined,
  target: string | undefined,
  fallbackCounts: PrSnapshot['counts'],
  signal?: AbortSignal,
): Promise<RequiredChecksEvaluation> {
  signal?.throwIfAborted();
  let json: string;
  try {
    json = await run(
      [
        'pr',
        'checks',
        ...(target ? [target] : []),
        '--required',
        '--json',
        'name,state,bucket,workflow,link',
      ],
      cwd,
      signal,
    );
  } catch (error) {
    if (signal?.aborted) throw error;
    const stdout = error instanceof Error && 'stdout' in error ? String(error.stdout).trim() : '';
    const stderr = error instanceof Error && 'stderr' in error ? String(error.stderr) : '';
    const code = error instanceof Error && 'code' in error ? error.code : undefined;
    if ((code === 1 || code === 8) && stdout.startsWith('[')) {
      try {
        return evaluateRequiredList(requiredChecksSchema.parse(JSON.parse(stdout)), fallbackCounts);
      } catch {
        return unknownChecks(pollError(error));
      }
    }
    if (/no required checks/i.test(stderr)) return evaluateRollupFallback(fallbackCounts);
    if (/no checks reported/i.test(stderr)) {
      return {
        status: 'empty',
        requiredConfigured: false,
        passed: 0,
        failed: 0,
        pending: 0,
        total: 0,
        failing: [],
        missing: [],
        checks: [],
        note: 'no checks reported',
      };
    }
    return unknownChecks(pollError(error));
  }
  try {
    return evaluateRequiredList(requiredChecksSchema.parse(JSON.parse(json)), fallbackCounts);
  } catch (error) {
    return unknownChecks(pollError(error));
  }
}

export async function readPrStatus(
  run: GhRunner,
  cwd: string | undefined,
  target?: string,
  signal?: AbortSignal,
): Promise<{ snapshot: PrSnapshot; requiredChecks: RequiredChecksEvaluation }> {
  const snapshot = await enrichPr(run, cwd ?? '', await viewPr(run, target, cwd, signal), signal);
  const requiredChecks =
    snapshot.state === 'OPEN'
      ? await readRequiredChecks(run, cwd, snapshot.url, snapshot.counts, signal)
      : evaluateRollupFallback(snapshot.counts);
  return { snapshot, requiredChecks };
}

/** Canonical `host/owner/repo` extracted from a GitHub PR URL, lowercased. */
export function canonicalPrRepo(prUrl: string): string | undefined {
  if (!githubPrUrl.test(prUrl)) return undefined;
  const parsed = URL.parse(canonicalPrUrl(prUrl));
  if (!parsed) return undefined;
  const parts = parsed.pathname.split('/').filter(Boolean);
  if (parts.length < 4 || parts[2] !== 'pull') return undefined;
  return `${parsed.hostname.toLowerCase()}/${parts[0].toLowerCase()}/${parts[1].toLowerCase()}`;
}

/** Canonical `host/owner/repo` extracted from an HTTPS, SSH, or SCP-style git remote URL. */
export function canonicalRemoteRepo(remoteUrl: string): string | undefined {
  const trimmed = remoteUrl.trim();
  if (!trimmed) return undefined;
  const scp = /^[^@\s/]+@([^:\s/]+):(.+?)(?:\.git)?\/?$/i.exec(trimmed);
  if (scp) {
    const parts = scp[2].replace(/^\/+/, '').split('/').filter(Boolean);
    if (parts.length !== 2) return undefined;
    return `${scp[1].toLowerCase()}/${parts[0].toLowerCase()}/${parts[1].toLowerCase()}`;
  }
  const parsed = URL.parse(trimmed);
  if (!parsed?.hostname) return undefined;
  const cleaned = parsed.pathname.replace(/\/+$/, '').replace(/\.git$/i, '');
  const parts = cleaned.split('/').filter(Boolean);
  if (parts.length !== 2) return undefined;
  return `${parsed.hostname.toLowerCase()}/${parts[0].toLowerCase()}/${parts[1].toLowerCase()}`;
}
