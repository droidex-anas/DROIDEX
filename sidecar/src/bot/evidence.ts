import { createHash } from 'node:crypto';
import type { BotEvidenceState, BotFileRef } from '@droidex/protocol';
import type { LibraryService } from '../library/LibraryService.js';
import { canonicalPrRepo } from '../pullRequests/prSnapshot.js';
import { isDeepStrictEqual } from 'node:util';
import {
  activeChild,
  type BotChildLaunch,
  type BotCommitment,
  type BotRecord,
} from './botStore.js';
import { BotMutationError, type BotService } from './BotService.js';
import { readControlledWorktreeRepo } from './childAllowList.js';
import { checkChildWorkspace } from './childLaunch.js';
import { awaitsUser } from './decisions.js';
import type { ArtifactOrigin } from './evidenceSchema.js';
import type { BotWatches } from './watches.js';
import { readWorktreeEvidence } from './worktreeEvidence.js';

type Criterion = BotCommitment['criteria'][number];
type Fact = NonNullable<Criterion['fact']>;
type LibraryRef = Extract<BotFileRef, { kind: 'library' }>;
type PrRead = Awaited<ReturnType<BotWatches['readEvidencePr']>>;
type Worktree = NonNullable<Awaited<ReturnType<typeof readWorktreeEvidence>>>;

export interface EvidenceSources {
  library?: Pick<LibraryService, 'readArtifact'>;
  watches?: Pick<BotWatches, 'readEvidencePr'>;
}

export interface FinishInput {
  id: string;
  revision: number;
  claims: { criterionId: string; evidenceId: string }[];
  summary: string;
}

interface Diagnosis {
  criterionId: string;
  state: Exclude<BotEvidenceState, 'verified'>;
  reason: string;
}
type Blocker =
  | { kind: 'decision'; decisionId: string }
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
  review: { pr: string; head: string } | undefined,
  requireCurrent: () => void,
): Promise<ArtifactOrigin> {
  await checkChildWorkspace(child);
  requireCurrent();
  if (review) {
    const repo = await readControlledWorktreeRepo(child.workspace.cwd, child.workspace.root);
    requireCurrent();
    if (!repo || repo !== canonicalPrRepo(review.pr))
      throw new Error('Save a review only for a pull request in your assigned repository.');
  }
  const pr = review && (await sources.watches?.readEvidencePr(review.pr, requireCurrent));
  requireCurrent();
  if (review && (child.kind !== 'review' || pr?.snapshot.headRefOid !== review.head))
    throw new Error('Save a PR review from its review child at the current PR head.');
  const worktree = await readWorktreeEvidence(child.workspace.cwd, child.workspace.branch);
  requireCurrent();
  if (!worktree) throw new Error('Could not bind the Library output to the child worktree.');
  return {
    chat: child.appSessionId,
    head: worktree.head,
    worktree: worktree.worktree,
    ...(pr && { reviewPr: pr.snapshot.url, reviewedHead: pr.snapshot.headRefOid }),
  };
}

function prMatches(
  snapshot: PrRead['snapshot'],
  wanted: NonNullable<Criterion['target']>['prState'],
) {
  switch (wanted) {
    case 'open':
      return snapshot.state === 'OPEN';
    case 'closed':
      return snapshot.state === 'CLOSED';
    case 'merged':
      return snapshot.state === 'MERGED';
    case 'ready-to-merge':
      return (
        snapshot.state === 'OPEN' &&
        !snapshot.isDraft &&
        snapshot.mergeable === 'MERGEABLE' &&
        (snapshot.reviewDecision === 'APPROVED' || snapshot.reviewDecision === null) &&
        snapshot.threads.length === 0
      );
    default:
      return false;
  }
}

interface Candidates {
  facts: Fact[];
  reason: string;
  state?: 'stale' | 'not-verifiable';
}

function evidenceWatches(bot: BotRecord, item: BotCommitment) {
  return bot.watches.flatMap((watch) => {
    if (
      watch.kind !== 'pr' ||
      watch.commitmentId !== item.commitmentId ||
      watch.state === 'cancelled' ||
      ['binding-invalid', 'registration-failed', 'child-stopped'].includes(watch.endedReason ?? '')
    )
      return [];
    const child = activeChild(bot, watch.chat);
    if (
      child?.kind !== 'implement' ||
      child.commitmentId !== item.commitmentId ||
      child.epoch !== watch.bindingEpoch ||
      child.workspace.branch !== watch.branch ||
      !bot.delegation.workspaces.includes(child.workspaceGrant)
    )
      return [];
    const { watchId, pr, repo, branch, chat, bindingEpoch, state } = watch;
    return [{ watchId, pr, repo, branch, chat, bindingEpoch, state }];
  });
}

function collector(
  bot: BotRecord,
  item: BotCommitment,
  sources: EvidenceSources,
  requireCurrent: () => void,
) {
  const watches = evidenceWatches(bot, item);
  const findWatch = (target?: string) => {
    const matches = target ? watches.filter(({ pr }) => samePr(pr, target)) : watches;
    const active = matches.filter(({ state }) => state === 'active');
    return { watch: active.at(0) ?? matches.at(-1), ambiguous: active.length > 1 };
  };
  const prReads = new Map<string, Promise<PrRead | undefined>>();
  const trees = new Map<string, Promise<Worktree | undefined>>();
  const tree = (child: BotChildLaunch) => {
    if (!bot.delegation.workspaces.includes(child.workspaceGrant))
      return Promise.resolve(undefined);
    const cwd = child.workspace.cwd;
    let read = trees.get(cwd);
    if (!read) {
      read = checkChildWorkspace(child)
        .then(() => readWorktreeEvidence(cwd, child.workspace.branch))
        .catch(() => undefined);
      trees.set(cwd, read);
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

  const writerReads = new Map<string, Promise<Worktree | undefined>>();
  function readWriter(watch: (typeof watches)[number], snapshot: PrRead['snapshot']) {
    if (
      snapshot.headRepo !== watch.repo ||
      snapshot.headRefName !== watch.branch ||
      snapshot.isCrossRepository === true
    )
      return Promise.resolve(undefined);
    const child = activeChild(bot, watch.chat);
    if (!child) return Promise.resolve(undefined);
    let read = writerReads.get(watch.watchId);
    if (!read) {
      read = readControlledWorktreeRepo(child.workspace.cwd, child.workspace.root).then((repo) =>
        repo === watch.repo ? tree(child) : undefined,
      );
      writerReads.set(watch.watchId, read);
    }
    return read.then((local) =>
      local?.clean && local.head === snapshot.headRefOid ? local : undefined,
    );
  }

  async function pullRequest(criterion: Criterion): Promise<Candidates> {
    const target = criterion.target?.pr;
    const { watch, ambiguous } = findWatch(target);
    const url = target ?? watch?.pr;
    if (!url || ambiguous)
      return {
        facts: [],
        reason: 'Set an exact PR target or bind one PR watch to this commitment.',
      };
    if (
      !watch &&
      bot.intents.some(
        ({ child }) => child?.commitmentId === item.commitmentId && child.kind === 'implement',
      )
    )
      return { facts: [], reason: 'Bind the PR to the commitment’s writer using watch_set.' };
    const read = await readPr(url);
    if (!read) return { facts: [], reason: 'The current pull request could not be verified.' };
    const { snapshot, requiredChecks } = read;
    if (!snapshot.headRefName || !snapshot.headRefOid || !samePr(url, snapshot.url))
      return { facts: [], reason: 'GitHub did not return the requested PR, branch and head.' };
    let worktree: string | undefined;
    if (watch) {
      const local = await readWriter(watch, snapshot);
      if (!local)
        return {
          facts: [],
          state: 'stale',
          reason: 'The writer worktree is unbound, has edits or is not at the current PR head.',
        };
      worktree = local.worktree;
    }
    const isGreen =
      requiredChecks.head === snapshot.headRefOid &&
      requiredChecks.status === 'passed' &&
      requiredChecks.total > 0 &&
      requiredChecks.passed === requiredChecks.total &&
      requiredChecks.failed === 0 &&
      requiredChecks.pending === 0 &&
      requiredChecks.missing.length === 0;
    const wanted = criterion.target?.prState;
    if (criterion.evidence === 'pr' && !wanted)
      return { facts: [], reason: 'Set the required PR state on the criterion.' };
    if (criterion.evidence === 'pr' && !prMatches(snapshot, wanted))
      return { facts: [], reason: `The pull request is not ${String(wanted)}.` };
    if (criterion.evidence === 'ci' || wanted === 'ready-to-merge') {
      if (!isGreen)
        return {
          facts: [],
          reason: `Checks at the current PR head are ${requiredChecks.status}; green is not verified.`,
        };
    }
    const summary =
      criterion.evidence === 'ci'
        ? `${String(requiredChecks.passed)}/${String(requiredChecks.total)} checks passed${requiredChecks.note ? ` (${requiredChecks.note})` : ''}.`
        : `PR #${String(snapshot.number)} is ${String(wanted)} on ${snapshot.headRefName}.`;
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
            worktree,
            ...(criterion.evidence === 'ci' || wanted === 'ready-to-merge'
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
    if (!library) return { facts: [], reason: 'Library is unavailable.' };
    const facts: Fact[] = [];
    let stale = false;
    const isReview = criterion.evidence === 'review';
    const target = criterion.target?.pr;
    const bound = findWatch(target);
    const reviewPr = target ?? bound.watch?.pr;
    if (isReview && (!reviewPr || bound.ambiguous))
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
      if (
        isReview &&
        (child.kind !== 'review' ||
          !reviewPr ||
          !origin.reviewPr ||
          !origin.reviewedHead ||
          !samePr(reviewPr, origin.reviewPr))
      )
        continue;
      let writerTree: string | undefined;
      if (origin.reviewPr) {
        const pr = await readPr(origin.reviewPr);
        const { watch, ambiguous } = findWatch(origin.reviewPr);
        if (!pr || pr.snapshot.headRefOid !== origin.reviewedHead || ambiguous) {
          stale = true;
          continue;
        }
        if (watch) {
          const writer = await readWriter(watch, pr.snapshot);
          if (!writer) {
            stale = true;
            continue;
          }
          writerTree = writer.worktree;
        }
      }
      const current = await tree(child);
      if (current?.worktree !== origin.worktree || current.head !== origin.head) {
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
        isReview && origin.reviewedHead ? `${origin.reviewedHead}:${boundTo}` : boundTo,
        `${read.title} (v${String(ref.version)})${read.content ? `: ${read.content.slice(0, 400)}` : ''}`,
      );
      if (!facts.some(({ evidenceId }) => evidenceId === candidate.evidenceId))
        facts.push(candidate);
    }
    return {
      facts,
      ...(stale && { state: 'stale' as const }),
      reason: stale
        ? 'The exact Library output, reviewed head or worktree changed.'
        : 'Save an output for this commitment and select its exact Library version.',
    };
  }

  return (criterion: Criterion): Promise<Candidates> | Candidates => {
    if (criterion.target?.localCheck)
      return {
        facts: [],
        state: 'not-verifiable',
        reason: 'Local test claims cannot be verified in this beta.',
      };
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

function readLibraryVersion(
  library: NonNullable<EvidenceSources['library']>,
  ref: LibraryRef,
  chat: string,
) {
  try {
    const read = library.readArtifact(ref.artifactId, ref.version);
    const version = read.versions.find((entry) => entry.version === ref.version);
    if (
      read.artifact.id !== ref.artifactId ||
      read.artifact.archived ||
      read.version !== ref.version ||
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

function pendingDecisions(bot: BotRecord, id: string): Blocker[] {
  return bot.decisions.flatMap((decision) =>
    decision.commitmentId === id &&
    (awaitsUser(decision, bot.policyRevision) || decision.state === 'settling')
      ? [{ kind: 'decision', decisionId: decision.id }]
      : [],
  );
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
  const claims = new Map(
    input.claims.map(({ criterionId, evidenceId }) => [criterionId, evidenceId]),
  );
  if (
    claims.size !== input.claims.length ||
    [...claims.keys()].some((id) => !item.criteria.some((criterion) => criterion.id === id))
  )
    throw new BotMutationError(
      'invalid',
      'Submit at most one claim per criterion on this commitment.',
    );
  const request = hash([[...claims].sort(), input.summary]);
  const verified = { status: 'verified' as const, id: input.id, revision: input.revision + 1 };
  if (
    item.status === 'verified' &&
    item.finish?.revision === input.revision &&
    item.finish.request === request
  )
    return verified;
  if (item.revision !== input.revision)
    throw new BotMutationError(
      'stale',
      'The Bot commitment changed; read item_list and retry.',
      item,
    );
  if (item.status === 'verified')
    throw new BotMutationError('refused', 'This commitment is already verified.');
  const blockers = pendingDecisions(bot, input.id);
  if (
    item.status === 'paused' ||
    item.status === 'failed' ||
    item.status === 'cancelled' ||
    item.status === 'waiting'
  )
    blockers.push({ kind: 'commitment', state: item.status });
  if (!item.criteria.length) blockers.push({ kind: 'commitment', state: 'empty' });
  const collect = collector(bot, item, sources, requireCurrent);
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
  const discovery = !claims.size;
  const criteria = read.map(({ criterion, candidates }): Criterion => {
    const claim = claims.get(criterion.id);
    const selected = claim && candidates.facts.find((entry) => entry.evidenceId === claim);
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
    if (candidates.state === 'not-verifiable') state = 'not-verifiable';
    else if (claim || previous || candidates.state === 'stale') state = 'stale';
    diagnostics.push({ criterionId: criterion.id, state, reason: candidates.reason });
    const { fact: old, ...rest } = criterion;
    return { ...rest, state, ...(state === 'stale' && old && { fact: old }) };
  });
  return service.applyFinish(input.id, input.revision, (draft, current) => {
    requireCurrent();
    if (current.status === 'verified') {
      if (current.finish?.revision === input.revision && current.finish.request === request)
        return verified;
      throw new BotMutationError('refused', 'This commitment is already verified.');
    }
    if (
      draft.policyRevision !== bot.policyRevision ||
      !isDeepStrictEqual(
        pendingDecisions(draft, input.id),
        blockers.filter((blocker) => blocker.kind === 'decision'),
      ) ||
      !isDeepStrictEqual(evidenceWatches(draft, current), evidenceWatches(bot, item)) ||
      !isDeepStrictEqual(
        draft.intents.filter(({ child }) => child?.commitmentId === input.id),
        bot.intents.filter(({ child }) => child?.commitmentId === input.id),
      )
    )
      throw new BotMutationError(
        'stale',
        'A decision, watch or scope changed. Read item_list and retry.',
      );
    if (!discovery && !blockers.length && !diagnostics.length) {
      current.criteria = criteria;
      current.status = 'verified';
      current.preview = 'All completion criteria verified.';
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
      if (
        !blockers.length &&
        diagnostics.some(({ state }) => state === 'not-verifiable') &&
        current.blocker?.kind !== 'not-verifiable'
      ) {
        current.status = 'needs-user';
        current.blocker = {
          kind: 'not-verifiable',
          text: 'A local check has no verifiable result in this beta.',
        };
        if (current.revision === input.revision) current.revision += 1;
        current.changedAt = Date.now();
      }
    }
    return {
      status: 'unverified' as const,
      id: input.id,
      revision: current.revision,
      blockers,
      missing: diagnostics.filter(({ state }) => state === 'missing'),
      stale: diagnostics.filter(({ state }) => state === 'stale'),
      notVerifiable: diagnostics.filter(({ state }) => state === 'not-verifiable'),
      evidence: read.flatMap(({ criterion, candidates }) =>
        candidates.facts.map((entry) => ({ criterionId: criterion.id, ...entry })),
      ),
    };
  });
}
