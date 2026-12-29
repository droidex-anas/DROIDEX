import { createHash } from 'node:crypto';
import type { BotEvidenceState, BotFileRef } from '@droidex/protocol';
import type { LibraryService } from '../library/LibraryService.js';
import { canonicalPrRepo } from '../pullRequests/prRepo.js';
import { isMergeable } from '../pullRequests/prSnapshot.js';
import { isDeepStrictEqual } from 'node:util';
import {
  hasWorked,
  isActiveChildIntent,
  type BotChildLaunch,
  type BotCommitment,
  type BotPrWatch,
  type BotRecord,
} from './botStore.js';
import { BotMutationError, type BotService } from './BotService.js';
import { readControlledWorktreeRepo } from './checkoutGit.js';
import { pushBranch } from './childBase.js';
import { checkChildWorkspace } from './childLaunch.js';
import { isDone } from './childDeliveries.js';
import { isWaiting } from './childSupervision.js';
import { childrenOf } from './commitments.js';
import { awaitsUser } from './decisions.js';
import type { ArtifactOrigin } from './evidenceSchema.js';
import { readVersion } from './outputs.js';
import { owesReport } from './views.js';
import type { BotWatches } from './watches.js';
import { readWorktreeEvidence } from './worktreeEvidence.js';

type Criterion = BotCommitment['criteria'][number];
type Fact = NonNullable<Criterion['fact']>;
type LibraryRef = Extract<BotFileRef, { kind: 'library' }>;
type PrRead = Awaited<ReturnType<BotWatches['readEvidencePr']>>;
/** What a child's worktree holds. Outside Git nothing records that, so it is empty. */
type Worktree = Partial<NonNullable<Awaited<ReturnType<typeof readWorktreeEvidence>>>>;

export interface EvidenceSources {
  library?: Pick<LibraryService, 'readArtifact'>;
  watches?: Pick<BotWatches, 'readEvidencePr'>;
}

/** What proves a criterion: a fact DROIDEX read, or what Bot saw when it checked the result itself. */
interface Claim {
  criterionId: string;
  evidenceId?: string;
  seen?: string;
}

export interface FinishInput {
  id: string;
  revision: number;
  claims: Claim[];
}

interface Diagnosis {
  criterionId: string;
  state: Exclude<BotEvidenceState, 'verified'>;
  reason: string;
}
type Blocker =
  | { kind: 'decision'; decisionId: string }
  | { kind: 'agent'; chat: string; reason: string }
  | {
      kind: 'commitment';
      state: 'paused' | 'failed' | 'cancelled' | 'waiting' | 'empty';
    };

function hash(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

function fact(binding: unknown[], boundTo: string, summary: string): Fact {
  return { evidenceId: `e_${hash(binding).slice(0, 48)}`, boundTo, summary, readAt: Date.now() };
}

function samePr(left: string, right: string): boolean {
  const repo = canonicalPrRepo(left);
  return (
    repo !== undefined &&
    repo === canonicalPrRepo(right) &&
    new URL(left).pathname.split('/')[4] === new URL(right).pathname.split('/')[4]
  );
}

export async function captureArtifactOrigin(
  sources: EvidenceSources,
  child: BotChildLaunch,
  reviewOf: string | undefined,
  requireCurrent: () => void,
): Promise<ArtifactOrigin> {
  await checkChildWorkspace(child);
  requireCurrent();
  if (reviewOf !== undefined) {
    if (child.kind !== 'review') throw new Error('Only a review child can review a pull request.');
    const repo = await readControlledWorktreeRepo(child.workspace.cwd, child.workspace.root);
    requireCurrent();
    if (!repo || !('branch' in child.workspace) || repo !== canonicalPrRepo(reviewOf))
      throw new Error('Save a review only for a pull request in your assigned repository.');
  }
  const pr = reviewOf && (await sources.watches?.readEvidencePr(reviewOf, requireCurrent));
  requireCurrent();
  if (reviewOf && !pr) throw new Error(UNREAD_PR);
  if (!('branch' in child.workspace)) return { chat: child.appSessionId };
  const worktree = await readWorktreeEvidence(child.workspace.cwd, child.workspace.branch);
  requireCurrent();
  if (!worktree) throw new Error('Could not bind the Library output to the child worktree.');
  if (pr && pr.snapshot.headRefOid !== worktree.head)
    throw new Error(
      `You read ${worktree.head}, and the pull request is at ${pr.snapshot.headRefOid} now. ${
        child.owner
          ? 'Once your agent has pushed all it committed, read the rest with changes_read and since, and save your review of that.'
          : 'Save your findings without reviewOf and report that. Bot can start a review of the new head.'
      }`,
    );
  return {
    chat: child.appSessionId,
    head: worktree.head,
    worktree: worktree.worktree,
    ...(pr && { reviewPr: pr.snapshot.url }),
  };
}

/** A merged pull request was open and ready before, so it is past both. */
function prMatches(
  snapshot: PrRead['snapshot'],
  wanted: NonNullable<Criterion['target']>['prState'],
) {
  const isMerged = snapshot.state === 'MERGED';
  switch (wanted) {
    case 'open':
      return isMerged || snapshot.state === 'OPEN';
    case 'closed':
      return snapshot.state === 'CLOSED';
    case 'merged':
      return isMerged;
    case 'ready-to-merge':
      return isMerged || isMergeable(snapshot);
    default:
      return false;
  }
}

interface Candidates {
  facts: Fact[];
  reason: string;
  isStale?: boolean;
}

/** The pull requests of a commitment's writers, which its criteria are about unless they name another. */
function watchedPrs(bot: BotRecord, item: BotCommitment): string[] {
  const writers = bot.intents.flatMap((intent) =>
    intent.child?.commitmentId === item.commitmentId &&
    intent.child.kind === 'implement' &&
    // A helper's goes into the branch of the agent it helps.
    intent.child.owner === undefined
      ? [
          {
            child: intent.child,
            branch: pushBranch(intent.child),
            counts: isActiveChildIntent(intent) || isDone(bot.intents, intent.child.appSessionId),
          },
        ]
      : [],
  );
  const watches = bot.watches.filter((watch): watch is BotPrWatch => {
    if (
      watch.kind !== 'pr' ||
      watch.commitmentId !== item.commitmentId ||
      watch.state === 'cancelled' ||
      watch.endedReason === 'binding-invalid'
    )
      return false;
    const grant = writers.find(({ child }) => child.appSessionId === watch.chat)?.child
      .workspaceGrant;
    const others = writers.filter(({ child }) => child.workspaceGrant === grant);
    // One that went on with another branch took the place of a writer stopped before it was done.
    return (
      others.at(-1)?.branch === watch.branch ||
      others.some(({ branch, counts }) => counts && branch === watch.branch)
    );
  });
  return [...new Set(watches.map(({ pr }) => pr))];
}

function collector(
  bot: BotRecord,
  item: BotCommitment,
  sources: EvidenceSources,
  requireCurrent: () => void,
  defaultPrs: string[],
) {
  // Stopping a child revokes its authority, not its worktree assignment.
  const writers = bot.intents.flatMap(({ child }) =>
    child?.commitmentId === item.commitmentId && child.kind === 'implement' ? [child] : [],
  );
  const prReads = new Map<string, Promise<PrRead | undefined>>();
  const trees = new Map<BotChildLaunch, Promise<Worktree | undefined>>();
  const tree = (child: BotChildLaunch) => {
    if (!bot.delegation.workspaces.includes(child.workspaceGrant))
      return Promise.resolve(undefined);
    const { workspace } = child;
    let read = trees.get(child);
    if (!read) {
      read = checkChildWorkspace(child)
        .then(() =>
          'branch' in workspace ? readWorktreeEvidence(workspace.cwd, workspace.branch) : {},
        )
        .catch(() => undefined);
      trees.set(child, read);
    }
    return read;
  };
  const readPr = (url: string) => {
    let read = prReads.get(url);
    if (!read) {
      read =
        sources.watches?.readEvidencePr(url, requireCurrent).catch(() => undefined) ??
        Promise.resolve(undefined);
      prReads.set(url, read);
    }
    return read;
  };

  /** The pull requests a criterion is about. One it does not name was given up if GitHub closed it and another is left. */
  async function prsOf({ target }: Criterion): Promise<string[]> {
    if (target?.pr) return [target.pr];
    if (defaultPrs.length < 2) return defaultPrs;
    const reads = await Promise.all(defaultPrs.map(readPr));
    const kept = defaultPrs.filter((_, index) => reads[index]?.snapshot.state !== 'CLOSED');
    return kept.length > 0 ? kept : defaultPrs;
  }

  async function verifyWriter(snapshot: PrRead['snapshot']) {
    const { headRepo, headRefName, headRefOid } = snapshot;
    if (
      !headRepo ||
      !headRefName ||
      headRepo !== canonicalPrRepo(snapshot.url) ||
      snapshot.isCrossRepository === true
    )
      return undefined;
    const matches = await Promise.all(
      writers
        .filter(
          (child) =>
            pushBranch(child) === headRefName &&
            bot.delegation.workspaces.includes(child.workspaceGrant),
        )
        .map(async (child) =>
          (await readControlledWorktreeRepo(child.workspace.cwd, child.workspace.root)) === headRepo
            ? child
            : undefined,
        ),
    );
    // One that continues a branch takes over from the writers it had.
    const writer = matches.findLast((child) => child !== undefined);
    if (!writer) return undefined;
    const local = await tree(writer);
    return local?.clean && local.head === headRefOid ? local : undefined;
  }

  const writerReads = new Map<PrRead['snapshot'], Promise<Worktree | undefined>>();
  function readWriter(snapshot: PrRead['snapshot']) {
    if (!writers.length) return Promise.resolve(undefined);
    let read = writerReads.get(snapshot);
    if (!read) {
      read = verifyWriter(snapshot);
      writerReads.set(snapshot, read);
    }
    return read;
  }

  async function pullRequest(criterion: Criterion): Promise<Candidates> {
    const urls = await prsOf(criterion);
    if (urls.length === 0)
      return {
        facts: [],
        reason: 'Set an exact PR target or bind one PR watch to this commitment.',
      };
    const reads = await Promise.all(urls.map((url) => readCriterion(criterion, url)));
    if (reads.length === 1) return reads[0];
    // The work is in all of them, so it has to hold for each.
    const lacking = reads.findIndex(({ facts }) => facts.length === 0);
    if (lacking >= 0)
      return { ...reads[lacking], reason: `${urls[lacking]}: ${reads[lacking].reason}` };
    const facts = reads.flatMap((read) => read.facts);
    const joined = (key: 'boundTo' | 'summary') => facts.map((entry) => entry[key]).join(' ');
    const ids = facts.map(({ evidenceId }) => evidenceId);
    return { reason: reads[0].reason, facts: [fact(ids, joined('boundTo'), joined('summary'))] };
  }

  async function readCriterion(criterion: Criterion, url: string): Promise<Candidates> {
    const read = await readPr(url);
    if (!read) return { facts: [], reason: UNREAD_PR };
    const { snapshot, requiredChecks } = read;
    if (!snapshot.headRefName || !snapshot.headRefOid || !samePr(url, snapshot.url))
      return { facts: [], reason: 'GitHub did not return the requested PR, branch and head.' };
    const wanted = criterion.target?.prState;
    if (criterion.evidence === 'pr' && !wanted)
      return { facts: [], reason: 'Set the required PR state on the criterion.' };
    if (criterion.evidence === 'pr' && !prMatches(snapshot, wanted))
      return { facts: [], reason: `The pull request is not ${String(wanted)}.` };
    // Merged or closed is final whatever a writer's worktree holds, so only work still open needs one.
    const isOver = snapshot.state === 'MERGED' || wanted === 'closed';
    const writer = isOver ? undefined : await readWriter(snapshot);
    if (!isOver && writers.length && !writer)
      return {
        facts: [],
        isStale: true,
        reason: 'The writer worktree is unbound, has edits or is not at the current PR head.',
      };
    const isGreen =
      requiredChecks.head === snapshot.headRefOid &&
      requiredChecks.status === 'passed' &&
      requiredChecks.total > 0 &&
      requiredChecks.passed === requiredChecks.total &&
      requiredChecks.failed === 0 &&
      requiredChecks.pending === 0 &&
      requiredChecks.missing.length === 0;
    const restsOnChecks = criterion.evidence === 'ci' || (wanted === 'ready-to-merge' && !isOver);
    if (restsOnChecks && !isGreen)
      return {
        facts: [],
        reason: `Checks at the current PR head are ${requiredChecks.status}; green is not verified.`,
      };
    const state = snapshot.state === 'MERGED' ? 'merged' : wanted;
    const summary =
      criterion.evidence === 'ci'
        ? `${String(requiredChecks.passed)}/${String(requiredChecks.total)} checks passed${requiredChecks.note ? ` (${requiredChecks.note})` : ''}.`
        : `PR #${String(snapshot.number)} is ${String(state)} on ${snapshot.headRefName}.`;
    return {
      reason: 'Select the evidence read at the current PR head.',
      facts: [
        fact(
          [
            item.commitmentId,
            criterion.id,
            snapshot.url,
            snapshot.headRefName,
            snapshot.headRefOid,
            writer?.worktree,
            ...(restsOnChecks
              ? [
                  requiredChecks.checks
                    .map(({ name, state, workflow }) => JSON.stringify([name, state, workflow]))
                    .sort(),
                ]
              : []),
            summary,
          ],
          snapshot.headRefOid,
          summary,
        ),
      ],
    };
  }

  async function artifact(criterion: Criterion): Promise<Candidates> {
    const library = sources.library;
    const hadAgent = hadAgentOn(bot, item.commitmentId);
    if (!library) return { facts: [], reason: 'Library is unavailable.' };
    const facts: Fact[] = [];
    let stale = false;
    let unread = false;
    const isReview = criterion.evidence === 'review';
    const prs = isReview ? await prsOf(criterion) : [];
    const reviewPr = prs.length === 1 ? prs[0] : undefined;
    if (isReview && !reviewPr)
      return { facts, reason: 'Set an exact PR target or bind one PR watch for review evidence.' };
    for (const receipt of bot.intents) {
      const origin = receipt.artifactOrigin;
      if (receipt.state !== 'delivered' || !origin) continue;
      const ref = item.outputs.find(
        (ref): ref is LibraryRef =>
          ref.kind === 'library' && isDeepStrictEqual(receipt.result, ref),
      );
      if (!ref) continue;
      const child = bot.intents.find((intent) => intent.child?.appSessionId === origin.chat)?.child;
      if (child?.commitmentId !== item.commitmentId) continue;
      // A helper is not at the job's last commit. What it finds in a review still counts.
      if (!isReview && child.owner !== undefined) continue;
      if (
        isReview &&
        (child.kind !== 'review' ||
          !reviewPr ||
          !origin.reviewPr ||
          !samePr(reviewPr, origin.reviewPr))
      )
        continue;
      let writerTree: string | undefined;
      if (origin.reviewPr) {
        const pr = await readPr(origin.reviewPr);
        if (!pr) {
          unread = true;
          continue;
        }
        if (pr.snapshot.headRefOid !== origin.head) {
          stale = true;
          continue;
        }
        const writer = await readWriter(pr.snapshot);
        if (writers.length && !writer) {
          stale = true;
          continue;
        }
        writerTree = writer?.worktree;
      }
      const current = await tree(child);
      if (!current || current.worktree !== origin.worktree || current.head !== origin.head) {
        stale = true;
        continue;
      }
      const read = readLibraryVersion(library, ref, origin.chat);
      if (!read || (isReview && (!read.content?.trim() || read.truncated))) {
        stale = true;
        continue;
      }
      const boundTo = `${ref.artifactId}@${String(ref.version)}`;
      const candidate = fact(
        [item.commitmentId, criterion.id, ref, origin, writerTree, read.versionId, read.content],
        isReview && origin.head ? `${origin.head}:${boundTo}` : boundTo,
        `${read.title} (v${String(ref.version)})${read.content ? `: ${read.content.slice(0, 400)}` : ''}`,
      );
      if (!facts.some(({ evidenceId }) => evidenceId === candidate.evidenceId))
        facts.push(candidate);
    }
    return {
      facts,
      ...(stale && { isStale: true }),
      reason: facts.length > 0 ? SELECT_OUTPUT : artifactReason(isReview, stale, unread, hadAgent),
    };
  }

  return (criterion: Criterion): Promise<Candidates> | Candidates => {
    switch (criterion.evidence) {
      case 'ci':
      case 'pr':
        return pullRequest(criterion);
      case 'artifact':
      case 'review':
        return artifact(criterion);
      case 'answer':
        return {
          reason: 'Select a settled answer from the user for this commitment.',
          facts: bot.decisions.flatMap((decision) => {
            const settlement = decision.settlement;
            if (
              decision.commitmentId !== item.commitmentId ||
              decision.criteriaChange ||
              decision.folder !== undefined ||
              decision.subject.kind !== 'user-choice' ||
              decision.state !== 'approved' ||
              settlement?.by !== 'user'
            )
              return [];
            const choice = settlement.choice;
            const answer =
              choice.kind === 'answer'
                ? choice.text
                : choice.kind === 'option'
                  ? choice.option
                  : undefined;
            return answer
              ? [
                  fact(
                    [item.commitmentId, criterion.id, decision.id, settlement.eventId],
                    decision.id,
                    `${decision.subject.question}: ${answer}`,
                  ),
                ]
              : [];
          }),
        };
    }
  };
}

const STILL_AT_WORK =
  'It has not reported on what you last gave it. Wait for its report, or stop it with chat_stop.';
const WAITS =
  'It waits for an answer before it goes on. See to that with chat_read, or stop it with chat_stop.';
const SELECT_OUTPUT = 'Give the evidenceId of the saved output that proves this.';
const CHECK_YOURSELF = 'Check the result yourself and say in seen what you saw.';
const AGENT_PROVES =
  'An agent did this work, so what proves it is an output it saved. Have it save one with artifact_save at its last commit, then give its evidenceId.';
const UNREAD_PR = 'The current pull request could not be verified.';

function artifactReason(
  isReview: boolean,
  isStale: boolean,
  isUnread: boolean,
  hadAgent: boolean,
): string {
  if (isUnread) return UNREAD_PR;
  if (isReview)
    return isStale
      ? 'The pull request, the review or its worktree changed since the review was saved. Have the pull request reviewed again as it is now.'
      : 'No review of this pull request is saved. Have a review child read it and save its findings with artifact_save, naming the pull request in reviewOf.';
  if (isStale)
    return 'The saved output or the worktree it came from changed. Have the child save it again at its last commit.';
  return hadAgent ? AGENT_PROVES : CHECK_YOURSELF;
}

/** Whether any agent ever worked on this commitment, stopped ones included. */
function hadAgentOn({ intents }: Readonly<BotRecord>, commitmentId: string): boolean {
  return intents.some((intent) => intent.child?.commitmentId === commitmentId && hasWorked(intent));
}

function checkClaim({ evidence }: Criterion, { evidenceId, seen }: Claim, hadAgent: boolean): void {
  if ((evidenceId === undefined) === (seen === undefined))
    throw new BotMutationError('invalid', 'Give each claim either an evidenceId or seen.');
  if (seen !== undefined && evidence !== 'artifact')
    throw new BotMutationError(
      'invalid',
      `What you saw yourself proves an artifact criterion. One of ${evidence} needs an evidenceId.`,
    );
  if (seen !== undefined && hadAgent) throw new BotMutationError('invalid', AGENT_PROVES);
}

function readLibraryVersion(
  library: NonNullable<EvidenceSources['library']>,
  ref: LibraryRef,
  chat: string,
) {
  try {
    const read = readVersion(library, ref.artifactId, ref.version);
    const version = read.versions.find((entry) => entry.version === ref.version);
    if (
      !read.objectPath ||
      version?.appSessionId !== chat ||
      version.authorKind !== 'agent' ||
      (read.content !== undefined && !read.content.trim())
    )
      return undefined;
    return {
      title: read.artifact.title,
      versionId: version.id,
      content: read.content,
      truncated: read.truncated,
    };
  } catch {
    return undefined;
  }
}

/** What keeps a commitment open, whatever its criteria say. */
function blockersOf(bot: BotRecord, { commitmentId, status, criteria }: BotCommitment): Blocker[] {
  const blockers = bot.decisions.flatMap((decision): Blocker[] =>
    decision.commitmentId === commitmentId &&
    (awaitsUser(decision, bot.policyRevision) || decision.state === 'settling')
      ? [{ kind: 'decision', decisionId: decision.id }]
      : [],
  );
  for (const { child } of childrenOf(bot, commitmentId)) {
    const chat = child.appSessionId;
    if (isWaiting(bot, chat)) blockers.push({ kind: 'agent', chat, reason: WAITS });
    else if (owesReport(bot, child)) blockers.push({ kind: 'agent', chat, reason: STILL_AT_WORK });
  }
  if (status === 'paused' || status === 'failed' || status === 'cancelled' || status === 'waiting')
    blockers.push({ kind: 'commitment', state: status });
  if (!criteria.length) blockers.push({ kind: 'commitment', state: 'empty' });
  return blockers;
}

export async function finishItem(
  service: BotService,
  sources: EvidenceSources,
  input: FinishInput,
  requireCurrent: () => void,
) {
  requireCurrent();
  const bot = service.readRecord();
  const item = bot.commitments.find(({ commitmentId }) => commitmentId === input.id);
  if (!item) throw new BotMutationError('not-found', 'Choose a commitment from item_list.');
  const claims = new Map(input.claims.map((claim) => [claim.criterionId, claim]));
  if (
    claims.size !== input.claims.length ||
    [...claims.keys()].some((id) => !item.criteria.some((criterion) => criterion.id === id))
  )
    throw new BotMutationError(
      'invalid',
      'Submit at most one claim per criterion on this commitment.',
    );
  const hadAgent = hadAgentOn(bot, item.commitmentId);
  for (const criterion of item.criteria) {
    const claim = claims.get(criterion.id);
    if (claim) checkClaim(criterion, claim, hadAgent);
  }
  const discovery = !claims.size;
  const request = hash(
    input.claims.map(({ criterionId, evidenceId, seen }) => [criterionId, evidenceId, seen]).sort(),
  );
  const verified = { status: 'verified' as const, id: input.id, revision: input.revision + 1 };
  if (
    item.status === 'verified' &&
    item.finish?.revision === input.revision &&
    item.finish.request === request
  )
    return verified;
  // Asking what is proven changes nothing the user agreed to, so it may name an old revision.
  if (!discovery && item.revision !== input.revision)
    throw new BotMutationError(
      'stale',
      `The commitment is at revision ${String(item.revision)} now. Read what changed with item_list, then retry.`,
      item,
    );
  if (item.status === 'verified')
    throw new BotMutationError('refused', 'This commitment is already verified.');
  const blockers = blockersOf(bot, item);
  const defaultPrs = watchedPrs(bot, item);
  const collect = collector(bot, item, sources, requireCurrent, defaultPrs);
  const read = blockers.some(({ kind }) => kind === 'commitment')
    ? []
    : await Promise.all(
        item.criteria.map(async (criterion) => ({
          criterion,
          candidates: await collect(criterion),
        })),
      );
  requireCurrent();
  const diagnostics: Diagnosis[] = [];
  const criteria = read.map(({ criterion, candidates }): Criterion => {
    const claim = claims.get(criterion.id);
    const selected =
      claim?.seen === undefined
        ? claim && candidates.facts.find(({ evidenceId }) => evidenceId === claim.evidenceId)
        : fact([item.commitmentId, criterion.id, claim.seen], 'own-check', claim.seen);
    if (selected) return { ...criterion, state: 'verified' as const, fact: selected };
    const previous = criterion.fact;
    if (
      !claim &&
      previous &&
      candidates.facts.some(({ evidenceId }) => evidenceId === previous.evidenceId)
    ) {
      if (!discovery)
        diagnostics.push({
          criterionId: criterion.id,
          state: 'missing',
          reason: candidates.reason,
        });
      return criterion;
    }
    let state: Diagnosis['state'] = 'missing';
    if (claim || previous || candidates.isStale) state = 'stale';
    diagnostics.push({ criterionId: criterion.id, state, reason: candidates.reason });
    const { fact: old, ...rest } = criterion;
    return { ...rest, state, ...(state === 'stale' && old && { fact: old }) };
  });
  return service.applyFinish(input.id, item.revision, (draft, current) => {
    requireCurrent();
    if (current.status === 'verified') {
      if (current.finish?.revision === input.revision && current.finish.request === request)
        return verified;
      throw new BotMutationError('refused', 'This commitment is already verified.');
    }
    if (
      draft.policyRevision !== bot.policyRevision ||
      !isDeepStrictEqual(blockersOf(draft, current), blockers) ||
      !isDeepStrictEqual(watchedPrs(draft, current), defaultPrs) ||
      !isDeepStrictEqual(
        draft.intents.filter(({ child }) => child?.commitmentId === input.id),
        bot.intents.filter(({ child }) => child?.commitmentId === input.id),
      )
    )
      throw new BotMutationError(
        'stale',
        'Something about it changed while its proof was read. Call item_finish again with claims: [], which also gives its revision now.',
      );
    if (!discovery && !blockers.length && !diagnostics.length) {
      current.criteria = criteria;
      current.status = 'verified';
      current.preview = 'Done and checked.';
      delete current.blocker;
      current.finish = { revision: input.revision, request };
      current.revision += 1;
      current.changedAt = Date.now();
      return verified;
    }
    if (!['paused', 'failed', 'cancelled', 'waiting'].includes(current.status)) {
      const next = criteria.map((criterion, i) => {
        const previous = current.criteria[i];
        return criterion.fact && criterion.fact.evidenceId === previous.fact?.evidenceId
          ? { ...criterion, fact: previous.fact }
          : criterion;
      });
      if (!isDeepStrictEqual(current.criteria, next)) {
        current.criteria = next;
        current.revision += 1;
        current.changedAt = Date.now();
      }
    }
    const evidence = read.flatMap(({ criterion, candidates }) =>
      candidates.facts.map((entry) => ({ criterionId: criterion.id, ...entry })),
    );
    const { revision } = current;
    // Of an output, a review or an answer, only Bot can say what it proves.
    const isProven = ({ criterion, candidates }: (typeof read)[number]) =>
      ['ci', 'pr'].includes(criterion.evidence) && candidates.facts.length === 1;
    if (discovery && !blockers.length && read.every(isProven))
      return {
        status: 'ready' as const,
        id: input.id,
        revision,
        claims: evidence.map(({ criterionId, evidenceId }) => ({ criterionId, evidenceId })),
        evidence,
        next: 'Every criterion is proven. Finish it now: call item_finish again with this revision and these claims.',
      };
    return {
      status: 'unverified' as const,
      id: input.id,
      revision,
      blockers,
      missing: diagnostics.filter(({ state }) => state === 'missing'),
      stale: diagnostics.filter(({ state }) => state === 'stale'),
      evidence,
      ...(!blockers.length && {
        next: `Call it again with one claim for each criterion: the evidenceId that proves it${hadAgent ? '' : ' or, for an artifact criterion, seen with what you checked yourself'}.`,
      }),
    };
  });
}
