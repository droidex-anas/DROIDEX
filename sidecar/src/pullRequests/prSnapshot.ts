import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { z } from 'zod';

import { canonicalPrUrl, githubPrUrl } from '@droidex/protocol';

const execFileAsync = promisify(execFile);

const reading = z.object({
  headRefOid: z.string().optional(),
  headRefName: z.string().optional(),
  baseRefName: z.string().min(1).optional(),
  headRepository: z.object({ name: z.string().min(1) }).nullish(),
  headRepositoryOwner: z.object({ login: z.string().min(1) }).nullish(),
  isCrossRepository: z.boolean().optional(),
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
      'number,url,state,isDraft,mergeable,reviewDecision,statusCheckRollup,author,headRefOid,headRefName,baseRefName,headRepository,headRepositoryOwner,isCrossRepository',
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
  const { statusCheckRollup, headRepository, headRepositoryOwner, ...metadata } = raw;
  const headOwner = headRepositoryOwner?.login.trim();
  const headName = headRepository?.name.trim();
  const headRepo =
    headOwner && headName
      ? `${new URL(raw.url).hostname.toLowerCase()}/${headOwner.toLowerCase()}/${headName.toLowerCase()}`
      : undefined;
  const snapshot = {
    ...metadata,
    ...(headRepo ? { headRepo } : {}),
    ...rollup(statusCheckRollup),
  };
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

const CHECK_RUN_PENDING = new Set(['QUEUED', 'IN_PROGRESS', 'WAITING', 'REQUESTED', 'PENDING']);

interface RequiredCheck {
  name: string;
  state: string;
  bucket: 'pass' | 'fail' | 'pending' | 'skipping' | 'unknown';
  workflow?: string;
  link?: string;
}

export interface RequiredChecksEvaluation {
  /**
   * 'passed' only when authoritative requirements and check results for the exact
   * observed head confirm every required check passed (or, when authoritatively
   * confirmed that zero required checks are configured, the observed head's rollup
   * is non-empty and every reported check explicitly passed).
   */
  status: 'passed' | 'failed' | 'pending' | 'empty' | 'unknown';
  head: string;
  requiredConfigured?: boolean;
  passed: number;
  failed: number;
  pending: number;
  total: number;
  failing: string[];
  missing: string[];
  checks: RequiredCheck[];
  headChanged?: boolean;
  note?: string;
}

const headCheckRunSchema = z.object({
  __typename: z.literal('CheckRun'),
  name: z.string().min(1),
  status: z.string(),
  conclusion: z.string().nullable(),
  startedAt: z.string().nullish(),
  detailsUrl: z.string().nullish(),
  isRequired: z.boolean().optional(),
  checkSuite: z
    .object({
      app: z.object({ databaseId: z.number().int().nullable().optional() }).nullish(),
      workflowRun: z
        .object({ workflow: z.object({ name: z.string().optional() }).nullish() })
        .nullish(),
    })
    .nullish(),
});

const headStatusContextSchema = z.object({
  __typename: z.literal('StatusContext'),
  context: z.string().min(1),
  state: z.string(),
  targetUrl: z.string().nullish(),
  isRequired: z.boolean().optional(),
});

const headContextNodeSchema = z.union([headCheckRunSchema, headStatusContextSchema]);
type HeadContextNode = z.infer<typeof headContextNodeSchema>;

const headChecksResponseSchema = z.object({
  data: z.object({
    repository: z.object({
      pullRequest: z
        .object({
          headRefOid: z.string().min(1),
          baseRefName: z.string().min(1),
          baseRef: z
            .object({
              refUpdateRule: z
                .object({
                  requiredStatusCheckContexts: z.array(z.string().min(1)).nullable().optional(),
                })
                .nullable()
                .optional(),
            })
            .nullable(),
          commits: z.object({
            nodes: z.array(
              z.object({
                commit: z.object({
                  oid: z.string().min(1),
                  statusCheckRollup: z
                    .object({
                      state: z.string().optional(),
                      contexts: z.object({
                        pageInfo: z
                          .object({
                            hasNextPage: z.boolean(),
                            endCursor: z.string().nullable(),
                          })
                          .optional(),
                        nodes: z.array(headContextNodeSchema),
                      }),
                    })
                    .nullable(),
                }),
              }),
            ),
          }),
        })
        .nullable(),
    }),
  }),
});

const branchRulesSchema = z.array(
  z.object({
    type: z.string(),
    parameters: z
      .object({
        required_status_checks: z
          .array(
            z.object({
              context: z.string().min(1),
              integration_id: z.number().nullable().optional(),
            }),
          )
          .optional(),
      })
      .optional(),
  }),
);

const headChecksQuery = `query($owner:String!,$repo:String!,$number:Int!,$after:String){
 repository(owner:$owner,name:$repo){pullRequest(number:$number){
 headRefOid baseRefName
 baseRef{refUpdateRule{requiredStatusCheckContexts}}
 commits(last:1){nodes{commit{oid statusCheckRollup{state contexts(first:100,after:$after){
 pageInfo{hasNextPage endCursor}
 nodes{__typename
 ... on CheckRun{name status conclusion startedAt detailsUrl isRequired(pullRequestNumber:$number) checkSuite{app{databaseId} workflowRun{workflow{name}}}}
 ... on StatusContext{context state targetUrl isRequired(pullRequestNumber:$number)}
 }}}}}}
 }}}`;

function nodeWorkflowName(node: HeadContextNode): string | undefined {
  return node.__typename === 'CheckRun'
    ? (node.checkSuite?.workflowRun?.workflow?.name ?? undefined)
    : undefined;
}

function nodeAppId(node: HeadContextNode): number | undefined {
  if (node.__typename !== 'CheckRun') return undefined;
  const id = node.checkSuite?.app?.databaseId;
  return typeof id === 'number' && id > 0 ? id : undefined;
}

function nodeName(node: HeadContextNode): string {
  return node.__typename === 'CheckRun' ? node.name : node.context;
}

function nodeLink(node: HeadContextNode): string | undefined {
  return (node.__typename === 'CheckRun' ? node.detailsUrl : node.targetUrl) ?? undefined;
}

function deduplicateHeadContexts(nodes: readonly HeadContextNode[]): HeadContextNode[] {
  const latest = new Map<string, HeadContextNode>();
  const started = (node: HeadContextNode) => {
    const raw = node.__typename === 'CheckRun' ? (node.startedAt ?? '') : '';
    return raw.startsWith('0001-01-01') ? '' : raw;
  };
  const undatedActive = (node: HeadContextNode) =>
    node.__typename === 'CheckRun' && node.status.toUpperCase() !== 'COMPLETED' && !started(node);
  for (const node of nodes) {
    const identity = JSON.stringify(
      node.__typename === 'StatusContext'
        ? ['status', node.context]
        : ['check', nodeAppId(node) ?? '', nodeWorkflowName(node) ?? '', node.name],
    );
    const prior = latest.get(identity);
    if (
      !prior ||
      undatedActive(node) ||
      (!undatedActive(prior) && started(node) >= started(prior))
    ) {
      latest.set(identity, node);
    }
  }
  return [...latest.values()];
}

function classifyHeadContext(node: HeadContextNode): RequiredCheck {
  const name = nodeName(node);
  const workflow = nodeWorkflowName(node);
  const link = nodeLink(node);
  const base = { name, ...(workflow && { workflow }), ...(link && { link }) };
  if (node.__typename === 'StatusContext') {
    const state = node.state.toUpperCase();
    if (state === 'SUCCESS') return { ...base, state, bucket: 'pass' };
    if (FAILED.has(state)) return { ...base, state, bucket: 'fail' };
    if (PENDING.has(state)) return { ...base, state, bucket: 'pending' };
    return { ...base, state, bucket: 'unknown' };
  }
  const status = node.status.toUpperCase();
  if (status !== 'COMPLETED') {
    if (CHECK_RUN_PENDING.has(status)) return { ...base, state: status, bucket: 'pending' };
    return { ...base, state: status, bucket: 'unknown' };
  }
  const conclusion = (node.conclusion ?? '').toUpperCase();
  if (conclusion === 'SUCCESS' || conclusion === 'NEUTRAL') {
    return { ...base, state: conclusion, bucket: 'pass' };
  }
  if (conclusion === 'SKIPPED') {
    return { ...base, state: conclusion, bucket: 'skipping' };
  }
  if (FAILED.has(conclusion) || conclusion === 'STALE') {
    return { ...base, state: conclusion, bucket: 'fail' };
  }
  return { ...base, state: conclusion || 'UNKNOWN', bucket: 'unknown' };
}

const RULES_PER_PAGE = 100;
const MAX_RULE_PAGES = 20;

interface RequiredCheckSpec {
  context: string;
  integrationId?: number;
}

function unknownChecks(
  head: string,
  note: string,
  options?: { headChanged?: boolean },
): RequiredChecksEvaluation {
  return {
    status: 'unknown',
    head,
    passed: 0,
    failed: 0,
    pending: 0,
    total: 0,
    failing: [],
    missing: [],
    checks: [],
    ...(options?.headChanged && { headChanged: true }),
    note,
  };
}

function evaluateAuthoritativeHeadChecks(
  head: string,
  configuredRequired: readonly RequiredCheckSpec[],
  nodes: readonly HeadContextNode[],
): RequiredChecksEvaluation {
  const latest = deduplicateHeadContexts(nodes);
  const specMap = new Map<string, RequiredCheckSpec>();
  const configuredNames = new Set<string>();
  const integrationIdsByContext = new Map<string, Set<number>>();
  for (const spec of configuredRequired) {
    const key = JSON.stringify([spec.context, spec.integrationId ?? null]);
    specMap.set(key, spec);
    configuredNames.add(spec.context);
    if (spec.integrationId !== undefined) {
      const ids = integrationIdsByContext.get(spec.context) ?? new Set<number>();
      ids.add(spec.integrationId);
      integrationIdsByContext.set(spec.context, ids);
    }
  }
  for (const node of latest) {
    const name = nodeName(node);
    if (node.isRequired === true && !configuredNames.has(name)) {
      specMap.set(JSON.stringify([name, null]), { context: name });
    }
  }
  const requiredSpecs = [...specMap.values()];

  if (requiredSpecs.length === 0) {
    if (latest.length === 0) {
      return {
        status: 'empty',
        head,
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
    let passed = 0;
    let failed = 0;
    let pending = 0;
    let unrecognized = false;
    const failing: string[] = [];
    const missing: string[] = [];
    const checks: RequiredCheck[] = [];
    for (const node of latest) {
      const check = classifyHeadContext(node);
      checks.push(check);
      if (check.bucket === 'fail') {
        failed += 1;
        if (failing.length < 10) failing.push(check.name);
      } else if (check.bucket === 'pending') {
        pending += 1;
        if (check.state === 'EXPECTED' && missing.length < 10) missing.push(check.name);
      } else if (check.bucket === 'pass' || check.bucket === 'skipping') {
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
          : !unrecognized && passed > 0 && passed === latest.length
            ? 'passed'
            : 'unknown';
    return {
      status,
      head,
      requiredConfigured: false,
      passed,
      failed,
      pending,
      total: latest.length,
      failing,
      missing,
      checks,
      note: 'no required checks configured',
    };
  }

  let passed = 0;
  let failed = 0;
  let pending = 0;
  let unrecognized = false;
  const failing: string[] = [];
  const missing: string[] = [];
  const checks: RequiredCheck[] = [];

  for (const spec of requiredSpecs) {
    // Only checks GitHub marks as required for this PR can satisfy a configured rule;
    // when a ruleset pins an integration_id, CheckRuns must also match that GitHub App.
    const requiredMatches = latest.filter(
      (node) => nodeName(node) === spec.context && node.isRequired === true,
    );
    let matches: HeadContextNode[];
    if (spec.integrationId !== undefined) {
      const ambiguousStatus = (integrationIdsByContext.get(spec.context)?.size ?? 0) > 1;
      const checkRunMatches = requiredMatches.filter(
        (node) => node.__typename === 'CheckRun' && nodeAppId(node) === spec.integrationId,
      );
      const statusMatches = requiredMatches.filter((node) => node.__typename === 'StatusContext');
      if (checkRunMatches.length > 0) {
        matches = checkRunMatches;
      } else if (statusMatches.length > 0 && ambiguousStatus) {
        unrecognized = true;
        continue;
      } else {
        matches = statusMatches;
      }
    } else {
      matches = requiredMatches;
    }

    if (matches.length === 0) {
      pending += 1;
      if (missing.length < 10) missing.push(spec.context);
      checks.push({ name: spec.context, state: 'MISSING', bucket: 'pending' });
      continue;
    }
    const classified = matches.map(classifyHeadContext);
    checks.push(...classified);
    if (classified.some((c) => c.bucket === 'fail')) {
      failed += 1;
      if (failing.length < 10) failing.push(spec.context);
    } else if (classified.some((c) => c.bucket === 'pending')) {
      pending += 1;
      if (classified.some((c) => c.state === 'EXPECTED') && missing.length < 10) {
        missing.push(spec.context);
      }
    } else if (classified.some((c) => c.bucket === 'unknown')) {
      unrecognized = true;
    } else {
      passed += 1;
    }
  }

  const total = requiredSpecs.length;
  const status =
    failed > 0
      ? 'failed'
      : pending > 0
        ? 'pending'
        : !unrecognized && passed > 0 && passed === total
          ? 'passed'
          : 'unknown';
  return {
    status,
    head,
    requiredConfigured: true,
    passed,
    failed,
    pending,
    total,
    failing,
    missing,
    checks,
  };
}

function parsePrCoordinates(
  prUrl: string,
): { hostname: string; owner: string; repo: string } | undefined {
  const parsed = URL.parse(prUrl);
  if (!parsed) return undefined;
  const parts = parsed.pathname.split('/').filter(Boolean);
  if (parts.length < 4 || parts[2] !== 'pull') return undefined;
  return { hostname: parsed.hostname, owner: parts[0], repo: parts[1] };
}

/**
 * Reads authoritative required check requirements (branch protection refUpdateRule +
 * all pages of active repository rulesets for the base branch) and head-bound status
 * check contexts for the exact observed `headRefOid`. Missing required checks, wrong
 * GitHub App source, head drift, empty rollups, unknown conclusions, and failed reads
 * are never green.
 */
export async function readRequiredChecks(
  run: GhRunner,
  cwd: string | undefined,
  pr: Pick<PrSnapshot, 'url' | 'number' | 'headRefOid'>,
  signal?: AbortSignal,
): Promise<RequiredChecksEvaluation> {
  signal?.throwIfAborted();
  const coords = parsePrCoordinates(pr.url);
  if (!coords) return unknownChecks(pr.headRefOid, 'Invalid pull request URL.');
  const { hostname, owner, repo } = coords;

  const nodes: HeadContextNode[] = [];
  let cursor: string | undefined;
  let baseRefName: string | undefined;
  let refUpdateContexts: string[] = [];

  try {
    for (let page = 0; page < 5; page += 1) {
      signal?.throwIfAborted();
      const json = await run(
        [
          'api',
          'graphql',
          '--hostname',
          hostname,
          '-f',
          `query=${headChecksQuery}`,
          '-f',
          `owner=${owner}`,
          '-f',
          `repo=${repo}`,
          '-F',
          `number=${String(pr.number)}`,
          ...(cursor ? ['-f', `after=${cursor}`] : []),
        ],
        cwd,
        signal,
      );
      const pullRequest = headChecksResponseSchema.parse(JSON.parse(json)).data.repository
        .pullRequest;
      if (!pullRequest) return unknownChecks(pr.headRefOid, 'Pull request could not be resolved.');
      if (pullRequest.headRefOid !== pr.headRefOid) {
        return unknownChecks(pr.headRefOid, 'PR head changed while reading checks.', {
          headChanged: true,
        });
      }
      if (!pullRequest.baseRef) {
        return unknownChecks(pr.headRefOid, 'Base branch rules could not be verified.');
      }
      const headCommit = pullRequest.commits.nodes.at(-1)?.commit;
      if (headCommit?.oid !== pr.headRefOid) {
        return unknownChecks(pr.headRefOid, 'PR head commit changed while reading checks.', {
          headChanged: true,
        });
      }
      baseRefName = pullRequest.baseRefName;
      if (page === 0) {
        refUpdateContexts = pullRequest.baseRef.refUpdateRule?.requiredStatusCheckContexts ?? [];
      }
      const rollupData = headCommit.statusCheckRollup;
      if (rollupData) {
        nodes.push(...rollupData.contexts.nodes);
        const info = rollupData.contexts.pageInfo;
        if (info?.hasNextPage && info.endCursor) {
          cursor = info.endCursor;
          if (page === 4) {
            return unknownChecks(
              pr.headRefOid,
              'Status check contexts exceeded pagination limit; cannot verify all checks.',
            );
          }
          continue;
        }
      }
      break;
    }

    if (!baseRefName) {
      return unknownChecks(pr.headRefOid, 'Base branch could not be resolved.');
    }

    const rules: z.infer<typeof branchRulesSchema> = [];
    for (let page = 1; page <= MAX_RULE_PAGES; page += 1) {
      signal?.throwIfAborted();
      const rulesJson = await run(
        [
          'api',
          '--hostname',
          hostname,
          `repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/rules/branches/${encodeURIComponent(baseRefName)}?per_page=${String(RULES_PER_PAGE)}&page=${String(page)}`,
        ],
        cwd,
        signal,
      );
      const pageRules = branchRulesSchema.parse(JSON.parse(rulesJson));
      rules.push(...pageRules);
      if (pageRules.length < RULES_PER_PAGE) break;
      if (page === MAX_RULE_PAGES) {
        return unknownChecks(
          pr.headRefOid,
          'Branch rules exceeded pagination limit; cannot verify all required checks.',
        );
      }
    }

    const rulesetSpecs: RequiredCheckSpec[] = [];
    for (const rule of rules) {
      if (rule.type !== 'required_status_checks') continue;
      const entries = rule.parameters?.required_status_checks;
      if (!Array.isArray(entries)) {
        return unknownChecks(pr.headRefOid, 'Required status check rules could not be verified.');
      }
      for (const entry of entries) {
        const integrationId =
          typeof entry.integration_id === 'number' && entry.integration_id > 0
            ? entry.integration_id
            : undefined;
        rulesetSpecs.push({
          context: entry.context,
          ...(integrationId !== undefined && { integrationId }),
        });
      }
    }

    const configured: RequiredCheckSpec[] = [
      ...refUpdateContexts.map((context) => ({ context })),
      ...rulesetSpecs,
    ];
    return evaluateAuthoritativeHeadChecks(pr.headRefOid, configured, nodes);
  } catch (error) {
    if (signal?.aborted) throw error;
    return unknownChecks(pr.headRefOid, pollError(error));
  }
}

export async function readPrStatus(
  run: GhRunner,
  cwd: string | undefined,
  target?: string,
  signal?: AbortSignal,
): Promise<{ snapshot: PrSnapshot; requiredChecks: RequiredChecksEvaluation }> {
  const snapshot = await enrichPr(run, cwd ?? '', await viewPr(run, target, cwd, signal), signal);
  const requiredChecks = await readRequiredChecks(run, cwd, snapshot, signal);
  return { snapshot, requiredChecks };
}

/**
 * Revalidates the live PR metadata and authoritative GraphQL head commit right before
 * handing off a fix turn. Returns the live PR snapshot metadata when still OPEN at
 * `expectedHead`, or `undefined` if the head drifted, the PR is no longer open, or
 * GitHub could not confirm the head.
 */
export async function confirmPrHead(
  run: GhRunner,
  cwd: string | undefined,
  pr: Pick<PrSnapshot, 'url' | 'number' | 'headRefOid'>,
  signal?: AbortSignal,
): Promise<PrSnapshot | undefined> {
  signal?.throwIfAborted();
  const coords = parsePrCoordinates(pr.url);
  if (!coords) return undefined;
  try {
    const raw = fullReading.parse(JSON.parse(await viewPr(run, pr.url, cwd, signal)));
    if (raw.state !== 'OPEN' || raw.number !== pr.number || raw.headRefOid !== pr.headRefOid) {
      return undefined;
    }
    signal?.throwIfAborted();
    const json = await run(
      [
        'api',
        'graphql',
        '--hostname',
        coords.hostname,
        '-f',
        `query=${headChecksQuery}`,
        '-f',
        `owner=${coords.owner}`,
        '-f',
        `repo=${coords.repo}`,
        '-F',
        `number=${String(pr.number)}`,
      ],
      cwd,
      signal,
    );
    const pullRequest = headChecksResponseSchema.parse(JSON.parse(json)).data.repository
      .pullRequest;
    const headCommit = pullRequest?.commits.nodes.at(-1)?.commit;
    if (pullRequest?.headRefOid !== pr.headRefOid || headCommit?.oid !== pr.headRefOid) {
      return undefined;
    }
    const { statusCheckRollup, headRepository, headRepositoryOwner, ...metadata } = raw;
    const headOwner = headRepositoryOwner?.login.trim();
    const headName = headRepository?.name.trim();
    const headRepo =
      headOwner && headName
        ? `${new URL(raw.url).hostname.toLowerCase()}/${headOwner.toLowerCase()}/${headName.toLowerCase()}`
        : undefined;
    return {
      ...metadata,
      ...(headRepo ? { headRepo } : {}),
      ...rollup(statusCheckRollup),
      comments: [],
      reviews: [],
      threads: [],
    };
  } catch (error) {
    if (signal?.aborted) throw error;
    return undefined;
  }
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
