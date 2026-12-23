import { isDeepStrictEqual } from 'node:util';
import { canonicalPrRepo } from '../pullRequests/prRepo.js';
import { isMergeable, type GhRunner } from '../pullRequests/prSnapshot.js';
import type { BotService } from './BotService.js';
import type { BotDecision } from './botStore.js';
import { whatItSaid } from './childGit.js';
import { awaitsUser, decisionIdFor } from './decisions.js';
import type { BotWatches } from './watches.js';

// Merging a pull request once the user approves it. Home puts the card up;
// DROIDEX merges with the user's own GitHub login, at the head the card showed
// and no other, so no child needs a way to merge.

export type MergeSubject = Extract<BotDecision['subject'], { kind: 'merge' }>;

export interface MergeInput {
  commitmentId: string;
  pr: string;
}

export type MergeOutcome =
  | { result: 'merged' }
  | { result: 'not-merged' | 'merge-unconfirmed'; said: string };

/** Home tool `pr_merge`: one card for a pull request at its present head. `turnId` is the calling turn's delivery. */
export async function askToMerge(
  service: BotService,
  watches: BotWatches,
  { commitmentId, pr }: MergeInput,
  turnId: string,
  requireCurrent: () => void,
): Promise<string> {
  const { snapshot, requiredChecks } = await watches.readEvidencePr(pr, requireCurrent);
  const { url, number, title, baseRefName: base, headRefOid: head } = snapshot;
  if (!base || !title) throw new Error('GitHub did not say what it merges. Try again.');
  const subject: MergeSubject = { kind: 'merge', pr: url, number, title, base, head };
  const { open, before } = service.peek(({ decisions, policyRevision }) => {
    const cards = decisions.filter(
      (item) => item.subject.kind === 'merge' && item.subject.pr === url,
    );
    return { open: cards.find((card) => awaitsUser(card, policyRevision)), before: cards.length };
  });
  const isSame = isDeepStrictEqual(open?.subject, subject);
  // Its head, title or base moved since, and the user should approve what is there now.
  if (open && !isSame) await service.closeQuestion(open.id, requireCurrent);
  if (!isMergeable(snapshot) || !['passed', 'empty'].includes(requiredChecks.status))
    throw new Error('It is not ready to merge. pr_status says what it waits for.');
  if (open && isSame) return open.id;
  // Counting the cards before it keeps one that was withdrawn from passing for the new one.
  const id = decisionIdFor(turnId, url, before);
  return (await service.openDecision({ id, commitmentId, subject }, requireCurrent)).id;
}

/** What the card showed of the pull request, as `gh` prints it. */
const SHOWN = '[.headRefOid, .baseRefName, .title]';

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
    const present = await gh([
      'pr',
      'view',
      pr,
      '--json',
      'headRefOid,baseRefName,title',
      '--jq',
      SHOWN,
    ]);
    if (!isDeepStrictEqual(JSON.parse(present), [head, base, title]))
      throw new Error('Its head, base or title changed after the user saw the card. Ask again.');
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
  const state = await gh(['pr', 'view', pr, '--json', 'state', '--jq', '.state']).then(
    (said) => said.trim(),
    () => undefined,
  );
  if (state === 'MERGED') return { result: 'merged' };
  if (state !== undefined && refusal !== undefined) return { result: 'not-merged', said: refusal };
  const said =
    state === undefined
      ? 'GitHub did not answer afterwards.'
      : 'GitHub took it and has not merged it yet.';
  return { result: 'merge-unconfirmed', said };
}
