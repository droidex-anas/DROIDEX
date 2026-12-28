import { z } from 'zod';
import {
  FAILED,
  PENDING,
  pollError,
  readPrSnapshot,
  type GhRunner,
  type PrSnapshot,
} from './prSnapshot.js';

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
  creator: z.object({ __typename: z.string(), login: z.string() }).nullish(),
});

const headContextNodeSchema = z.union([headCheckRunSchema, headStatusContextSchema]);
type HeadContextNode = z.infer<typeof headContextNodeSchema> & {
  /** The GitHub App that set a commit status, looked up when a rule pins one. */
  statusAppId?: number | undefined;
};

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

const appSchema = z.object({ id: z.number().int().positive() });

const headChecksQuery = `query($owner:String!,$repo:String!,$number:Int!,$after:String){
 repository(owner:$owner,name:$repo){pullRequest(number:$number){
 headRefOid baseRefName
 baseRef{refUpdateRule{requiredStatusCheckContexts}}
 commits(last:1){nodes{commit{oid statusCheckRollup{state contexts(first:100,after:$after){
 pageInfo{hasNextPage endCursor}
 nodes{__typename
 ... on CheckRun{name status conclusion startedAt detailsUrl isRequired(pullRequestNumber:$number) checkSuite{app{databaseId} workflowRun{workflow{name}}}}
 ... on StatusContext{context state targetUrl isRequired(pullRequestNumber:$number) creator{__typename login}}
 }}}}}}
 }}}`;

function nodeWorkflowName(node: HeadContextNode): string | undefined {
  return node.__typename === 'CheckRun'
    ? (node.checkSuite?.workflowRun?.workflow?.name ?? undefined)
    : undefined;
}

function nodeAppId(node: HeadContextNode): number | undefined {
  if (node.__typename !== 'CheckRun') return node.statusAppId;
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

function unknownChecks(head: string, note: string): RequiredChecksEvaluation {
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
  for (const spec of configuredRequired) {
    const key = JSON.stringify([spec.context, spec.integrationId ?? null]);
    specMap.set(key, spec);
    configuredNames.add(spec.context);
  }
  for (const node of latest) {
    const name = nodeName(node);
    if (node.isRequired === true && !configuredNames.has(name)) {
      specMap.set(JSON.stringify([name, null]), { context: name });
    }
  }
  const requiredSpecs = [...specMap.values()];

  const requiredConfigured = requiredSpecs.length > 0;
  if (!requiredConfigured && latest.length === 0) {
    return {
      ...unknownChecks(head, 'no required checks configured; status check rollup is empty'),
      status: 'empty',
      requiredConfigured,
    };
  }

  const groups = requiredConfigured
    ? requiredSpecs.map((spec) => requiredGroup(spec, latest))
    : latest.map((node) => ({
        name: nodeName(node),
        checks: [classifyHeadContext(node)],
        appEvidence: true,
      }));
  let passed = 0;
  let failed = 0;
  let pending = 0;
  const failing: string[] = [];
  const missing: string[] = [];
  const unproven: string[] = [];
  for (const { name, checks, appEvidence } of groups) {
    if (checks.some((check) => check.bucket === 'fail')) {
      failed += 1;
      if (failing.length < 10) failing.push(name);
    } else if (checks.some((check) => check.bucket === 'pending')) {
      pending += 1;
      const absent = checks.some(({ state }) => state === 'EXPECTED' || state === 'MISSING');
      if (absent && missing.length < 10) missing.push(name);
    } else if (!appEvidence) {
      unproven.push(name);
    } else if (!checks.some((check) => check.bucket === 'unknown')) {
      passed += 1;
    }
  }

  let status: RequiredChecksEvaluation['status'] = 'unknown';
  if (failed > 0) status = 'failed';
  else if (pending > 0) status = 'pending';
  else if (passed === groups.length) status = 'passed';
  return {
    status,
    head,
    requiredConfigured,
    passed,
    failed,
    pending,
    total: groups.length,
    failing,
    missing,
    checks: groups.flatMap((group) => group.checks),
    ...(!requiredConfigured && { note: 'no required checks configured' }),
    ...(unproven.length > 0 && {
      note: `not shown to come from the GitHub App its rule names: ${unproven.join(', ')}`,
    }),
  };
}

interface CheckGroup {
  name: string;
  checks: RequiredCheck[];
  /** Whether a pinned rule was answered by its own GitHub App. */
  appEvidence: boolean;
}

function requiredGroup(spec: RequiredCheckSpec, latest: readonly HeadContextNode[]): CheckGroup {
  // Only checks GitHub marks as required for this PR can satisfy a configured rule;
  // when a ruleset pins an integration_id, CheckRuns must also match that GitHub App.
  // A commit status can block (fail or pending) whoever set it, but satisfies a
  // pinned rule only when the pinned app set it.
  const pinned = spec.integrationId !== undefined;
  const matches = latest.filter(
    (node) =>
      nodeName(node) === spec.context &&
      node.isRequired === true &&
      (!pinned || node.__typename === 'StatusContext' || nodeAppId(node) === spec.integrationId),
  );
  return {
    name: spec.context,
    checks: matches.length
      ? matches.map(classifyHeadContext)
      : [{ name: spec.context, state: 'MISSING', bucket: 'pending' }],
    appEvidence: !pinned || matches.some((node) => nodeAppId(node) === spec.integrationId),
  };
}

/**
 * The id of the GitHub App that set a commit status. GitHub reports only its
 * creator, taken from the token that set it: an app's bot, whose login is the
 * app's unique slug. An app that cannot be read stays unknown and proves nothing.
 */
async function readStatusAppId(
  run: GhRunner,
  hostname: string,
  node: HeadContextNode,
  signal?: AbortSignal,
): Promise<number | undefined> {
  if (node.__typename !== 'StatusContext' || node.creator?.__typename !== 'Bot') return undefined;
  const endpoint = `apps/${encodeURIComponent(node.creator.login)}`;
  try {
    const app = await run(['api', '--hostname', hostname, endpoint], undefined, signal);
    return appSchema.parse(JSON.parse(app)).id;
  } catch (error) {
    if (signal?.aborted) throw error;
    return undefined;
  }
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
  pr: Pick<PrSnapshot, 'url' | 'number' | 'headRefOid'>,
  signal?: AbortSignal,
): Promise<RequiredChecksEvaluation> {
  signal?.throwIfAborted();
  const { hostname, pathname } = new URL(pr.url);
  const [, owner, repo] = pathname.split('/');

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
        undefined,
        signal,
      );
      const pullRequest = headChecksResponseSchema.parse(JSON.parse(json)).data.repository
        .pullRequest;
      if (!pullRequest) return unknownChecks(pr.headRefOid, 'Pull request could not be resolved.');
      if (pullRequest.headRefOid !== pr.headRefOid) {
        return unknownChecks(pr.headRefOid, 'PR head changed while reading checks.');
      }
      if (!pullRequest.baseRef) {
        return unknownChecks(pr.headRefOid, 'Base branch rules could not be verified.');
      }
      const headCommit = pullRequest.commits.nodes.at(-1)?.commit;
      if (headCommit?.oid !== pr.headRefOid) {
        return unknownChecks(pr.headRefOid, 'PR head commit changed while reading checks.');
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
        undefined,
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

    for (const node of nodes) {
      if (rulesetSpecs.some((spec) => spec.integrationId && spec.context === nodeName(node)))
        node.statusAppId = await readStatusAppId(run, hostname, node, signal);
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

/** A pull request as it stands, with its required checks read at the same head. */
export async function readPrStatus(
  run: GhRunner,
  url: string,
  signal?: AbortSignal,
): Promise<{ snapshot: PrSnapshot; requiredChecks: RequiredChecksEvaluation }> {
  const snapshot = await readPrSnapshot(run, url, signal);
  return { snapshot, requiredChecks: await readRequiredChecks(run, snapshot, signal) };
}
