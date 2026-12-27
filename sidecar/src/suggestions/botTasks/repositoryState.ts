import { canonicalPrUrl } from '@droidex/protocol';
import { z } from 'zod';
import type { GhRunner } from '../../pullRequests/prSnapshot.js';

const COMMITS_READ = 50;
const PULL_REQUESTS_READ = 50;

const checksState = z.object({ state: z.string() }).nullable();

const commitSchema = z.object({
  oid: z.string(),
  url: z.string(),
  messageHeadline: z.string(),
  statusCheckRollup: checksState,
  parents: z.object({ nodes: z.array(z.object({ oid: z.string() })) }),
});

const pullRequestSchema = z.object({
  number: z.number().int(),
  title: z.string(),
  url: z.string(),
  isDraft: z.boolean(),
  mergeable: z.string(),
  reviewDecision: z.string().nullable(),
  updatedAt: z.string(),
  viewerDidAuthor: z.boolean(),
  author: z.object({ login: z.string() }).nullable(),
  reviewRequests: z.object({
    nodes: z.array(
      z.object({ requestedReviewer: z.object({ login: z.string().optional() }).nullable() }),
    ),
  }),
  reviewThreads: z.object({
    nodes: z.array(z.object({ isResolved: z.boolean(), isOutdated: z.boolean() })),
  }),
  commits: z.object({
    nodes: z.array(z.object({ commit: z.object({ statusCheckRollup: checksState }) })),
  }),
});

const stateSchema = z.object({
  data: z.object({
    viewer: z.object({ login: z.string() }),
    repository: z.object({
      nameWithOwner: z.string(),
      viewerPermission: z.string().nullable(),
      defaultBranchRef: z
        .object({
          name: z.string(),
          target: z.object({ history: z.object({ nodes: z.array(commitSchema) }) }),
        })
        .nullable(),
      pullRequests: z.object({ nodes: z.array(pullRequestSchema) }),
    }),
  }),
});

const alertsSchema = z.object({
  data: z.object({
    repository: z.object({
      vulnerabilityAlerts: z.object({
        nodes: z.array(
          z.object({
            number: z.number().int(),
            securityVulnerability: z.object({
              severity: z.string(),
              package: z.object({ name: z.string() }),
            }),
          }),
        ),
      }),
    }),
  }),
});

const STATE = `query($owner:String!,$repo:String!){
 viewer{login}
 repository(owner:$owner,name:$repo){
 nameWithOwner viewerPermission
 defaultBranchRef{name target{... on Commit{history(first:${String(COMMITS_READ)}){nodes{
 oid url messageHeadline statusCheckRollup{state} parents(first:1){nodes{oid}}}}}}}
 pullRequests(states:OPEN,first:${String(PULL_REQUESTS_READ)},orderBy:{field:UPDATED_AT,direction:DESC}){nodes{
 number title url isDraft mergeable reviewDecision updatedAt viewerDidAuthor author{login}
 reviewRequests(first:20){nodes{requestedReviewer{... on User{login}}}}
 reviewThreads(first:50){nodes{isResolved isOutdated}}
 commits(last:1){nodes{commit{statusCheckRollup{state}}}}}}
 }}`;

const ALERTS = `query($owner:String!,$repo:String!){
 repository(owner:$owner,name:$repo){vulnerabilityAlerts(states:OPEN,first:50){nodes{
 number securityVulnerability{severity package{name}}}}}}`;

/** What the checks of a commit came to. Undefined while they run, or without any. */
type Checks = 'passed' | 'failed' | undefined;

export interface BranchCommit {
  oid: string;
  url: string;
  headline: string;
  checks: Checks;
}

export interface OpenPullRequest {
  number: number;
  title: string;
  url: string;
  author: string;
  isMine: boolean;
  isDraft: boolean;
  checks: Checks;
  hasConflicts: boolean;
  /** GitHub works this out only after someone asks. */
  canMergeCleanly: boolean;
  /** Changes were asked for, or a comment on the code stands unanswered. */
  awaitsAnswer: boolean;
  needsApproval: boolean;
  asksMyReview: boolean;
  updatedAt: number;
}

interface SecurityAlert {
  number: number;
  package: string;
  severity: string;
}

/** A repository on GitHub, as far as something in it may be worth doing. */
export interface RepositoryState {
  name: string;
  branch: string;
  /** The default branch's own commits, newest first, without those that merges brought in. */
  commits: BranchCommit[];
  pullRequests: OpenPullRequest[];
  /** Undefined when they could not be read: they are off, or not for this user to see. */
  alerts: SecurityAlert[] | undefined;
  canPush: boolean;
}

/** `repo` is `host/owner/name`. One request, and a second for the alerts of a repository the user looks after. */
export async function readRepositoryState(run: GhRunner, repo: string): Promise<RepositoryState> {
  const [host, owner, name] = repo.split('/');
  const ask = (query: string) =>
    run([
      'api',
      'graphql',
      '--hostname',
      host,
      '-f',
      `query=${query}`,
      '-f',
      `owner=${owner}`,
      '-f',
      `repo=${name}`,
    ]);
  const { viewer, repository } = stateSchema.parse(JSON.parse(await ask(STATE))).data;
  const canPush = ['ADMIN', 'MAINTAIN', 'WRITE'].includes(repository.viewerPermission ?? '');
  return {
    name: repository.nameWithOwner,
    branch: repository.defaultBranchRef?.name ?? '',
    commits: ownCommits(repository.defaultBranchRef?.target.history.nodes ?? []),
    pullRequests: repository.pullRequests.nodes.map((pr) => openPullRequest(pr, viewer.login)),
    alerts: canPush ? await ask(ALERTS).then(alertsIn, () => undefined) : undefined,
    canPush,
  };
}

/** A merge's checks speak for the branch. Those of the commits it brought in ran before it. */
function ownCommits(history: readonly z.infer<typeof commitSchema>[]): BranchCommit[] {
  const byId = new Map(history.map((commit) => [commit.oid, commit]));
  const own: BranchCommit[] = [];
  for (let commit = history.at(0); commit; commit = byId.get(commit.parents.nodes.at(0)?.oid ?? ''))
    own.push({
      oid: commit.oid,
      url: commit.url,
      headline: commit.messageHeadline,
      checks: checksOf(commit.statusCheckRollup),
    });
  return own;
}

function openPullRequest(pr: z.infer<typeof pullRequestSchema>, viewer: string): OpenPullRequest {
  const { number, title, url, isDraft, mergeable, reviewDecision } = pr;
  return {
    number,
    title,
    url: canonicalPrUrl(url),
    isDraft,
    author: pr.author?.login ?? 'someone',
    isMine: pr.viewerDidAuthor,
    checks: checksOf(pr.commits.nodes.at(0)?.commit.statusCheckRollup ?? null),
    hasConflicts: mergeable === 'CONFLICTING',
    canMergeCleanly: mergeable === 'MERGEABLE',
    awaitsAnswer:
      reviewDecision === 'CHANGES_REQUESTED' ||
      pr.reviewThreads.nodes.some(({ isResolved, isOutdated }) => !isResolved && !isOutdated),
    needsApproval: reviewDecision === 'REVIEW_REQUIRED',
    asksMyReview: pr.reviewRequests.nodes.some(
      ({ requestedReviewer }) => requestedReviewer?.login === viewer,
    ),
    updatedAt: Date.parse(pr.updatedAt),
  };
}

function checksOf(rollup: z.infer<typeof checksState>): Checks {
  if (rollup?.state === 'SUCCESS') return 'passed';
  return rollup?.state === 'FAILURE' || rollup?.state === 'ERROR' ? 'failed' : undefined;
}

const alertsIn = (json: string): SecurityAlert[] =>
  alertsSchema
    .parse(JSON.parse(json))
    .data.repository.vulnerabilityAlerts.nodes.map(({ number, securityVulnerability }) => ({
      number,
      package: securityVulnerability.package.name,
      severity: securityVulnerability.severity.toLowerCase(),
    }));
