import { isDeepStrictEqual } from 'node:util';
import { canonicalPrRepo } from '../pullRequests/prRepo.js';
import { isMergeable, whatItSaid, type GhRunner } from '../pullRequests/prSnapshot.js';
import type { BotService } from './BotService.js';
import { isOpenCommitment, isPaused, type BotDecision } from './botStore.js';
import { awaitsUser, decisionIdFor } from './decisions.js';
import type { BotWatches } from './watches.js';

// Merging a pull request for Home. Into a default branch the user approves it
// first, on a card. DROIDEX merges with the user's own GitHub login, at the head
// that was read or that the card showed and no other.

export type MergeSubject = Extract<BotDecision['subject'], { kind: 'merge' }>;

export interface MergeInput {
  commitmentId: string;
  pr: string;
}

export type MergeOutcome =
  | { result: 'merged' }
  | { result: 'not-merged' | 'merge-unconfirmed'; said: string };

const NOT_READY =
  'It is not ready to merge. See in pr_status what it waits for, have that done, then ask again.';

interface MergeContext {
  service: BotService;
  watches: BotWatches;
}

/**
 * Home tool `pr_merge`. A pull request merges at once at its present head, or
 * gets one card for that when it goes into a default branch or GitHub does not
 * say. `turnId` is the calling turn's delivery.
 */
export async function mergeOrAsk(
  { service, watches }: MergeContext,
  { commitmentId, pr }: MergeInput,
  turnId: string,
  requireCurrent: () => void,
): Promise<MergeOutcome | { decisionId: string; next: string }> {
  const { snapshot, requiredChecks } = await watches.readEvidencePr(pr, requireCurrent);
  const { url, number, title, state, baseRefName: base, headRefOid: head } = snapshot;
  if (!base || !title) throw new Error('GitHub did not say what it merges. Try again.');
  const subject: MergeSubject = { kind: 'merge', pr: url, number, title, base, head };
  const { open, before } = service.peek(({ decisions, policyRevision }) => {
    const cards = decisions.filter(
      (item) => item.subject.kind === 'merge' && item.subject.pr === url,
    );
    return { open: cards.find((card) => awaitsUser(card, policyRevision)), before: cards.length };
  });
  const isSame = open?.commitmentId === commitmentId && isDeepStrictEqual(open.subject, subject);
  // The user should approve what is there now, or nothing once it is merged.
  if (open && (!isSame || state === 'MERGED')) await service.closeQuestion(open.id, requireCurrent);
  // As a repeated call finds it.
  if (state === 'MERGED') return { result: 'merged' };
  const isCounted = ['passed', 'empty'].includes(requiredChecks.status);
  // Where DROIDEX cannot account for every check, GitHub's word is enough for a card, which the user decides on.
  const isClean = requiredChecks.status === 'unknown' && snapshot.mergeStateStatus === 'CLEAN';
  if (!isMergeable(snapshot) || !(isCounted || isClean)) throw new Error(NOT_READY);
  if (await watches.mergesElsewhere(url)) {
    if (!isCounted) throw new Error(NOT_READY);
    if (open && isSame) await service.closeQuestion(open.id, requireCurrent);
    return watches.mergePr(subject, () => {
      requireCurrent();
      const isOpen = service.peek(
        (bot) =>
          !isPaused(bot, commitmentId) &&
          bot.commitments.some(
            (item) => item.commitmentId === commitmentId && isOpenCommitment(item),
          ),
      );
      if (!isOpen) throw new Error('The user paused or closed the work first.');
    });
  }
  const next = 'The card is up. What came of it arrives as an update.';
  if (open && isSame) return { decisionId: open.id, next };
  // Counting the cards before it keeps one that was withdrawn from passing for the new one.
  const id = decisionIdFor(turnId, url, before);
  const card = await service.openDecision({ id, commitmentId, subject }, requireCurrent);
  return { decisionId: card.id, next };
}

/** What the card showed of the pull request, and its state, as GitHub has them now. */
async function readShown(gh: GhRunner, pr: string) {
  const fields = 'headRefOid,baseRefName,title,state';
  const list = '[.headRefOid, .baseRefName, .title, .state]';
  const read = await gh(['pr', 'view', pr, '--json', fields, '--jq', list]);
  const [head, base, title, state] = JSON.parse(read) as unknown[];
  return { head, base, title, state };
}

/** Merges the way the repository does by default. GitHub's own state afterwards decides what happened. */
export async function mergePullRequest(
  gh: GhRunner,
  { pr, head, base, title }: MergeSubject,
  requireCurrent: () => void,
): Promise<MergeOutcome> {
  const repo = canonicalPrRepo(pr);
  if (!repo) return { result: 'not-merged', said: 'That is not a GitHub pull request.' };
  const method = 'viewerDefaultMergeMethod';
  let usual: string;
  try {
    usual = await gh(['repo', 'view', repo, '--json', method, '--jq', `.${method}`]);
    const now = await readShown(gh, pr);
    if (now.head !== head || now.base !== base || now.title !== title)
      throw new Error('Its head, base or title changed before it could merge. Ask again.');
    requireCurrent();
  } catch (error) {
    return { result: 'not-merged', said: whatItSaid(error) };
  }
  let refusal: string | undefined;
  try {
    await gh(['pr', 'merge', pr, `--${usual.trim().toLowerCase()}`, '--match-head-commit', head]);
  } catch (error) {
    refusal = whatItSaid(error);
  }
  const after = await readShown(gh, pr).catch(() => undefined);
  if (!after) return { result: 'merge-unconfirmed', said: 'GitHub did not answer afterwards.' };
  const isAsShown = after.head === head && after.base === base;
  if (after.state === 'MERGED' && isAsShown) return { result: 'merged' };
  if (after.state === 'MERGED')
    return { result: 'merge-unconfirmed', said: 'It was merged, but with another head or base.' };
  if (refusal !== undefined) return { result: 'not-merged', said: refusal };
  return { result: 'merge-unconfirmed', said: 'GitHub took it and has not merged it yet.' };
}
