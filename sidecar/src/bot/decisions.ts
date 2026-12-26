import { createHash, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type {
  BotDecisionChoice,
  BotDecisionView,
  PermissionRequest,
  SessionQuestion,
} from '@droidex/protocol';
import type { ComputerUse } from '../computerUse/ComputerUse.js';
import { singleShellCommand, watchesCi } from '../projects/gateApproval.js';
import { mergesElsewhere } from '../projects/mergeBases.js';
import type { ProviderApprovalRequest } from '../providers/interactions.js';
import { ghRunner, type GhRunner } from '../pullRequests/prSnapshot.js';
import { errMsg } from '../errors.js';
import {
  appUseAsked,
  askerIn,
  lateAnswer,
  outcomeOf,
  type AppAnswer,
  type AppUse,
} from './appUse.js';
import { HOME_AUTONOMY } from './botRoles.js';
import type { BotService } from './BotService.js';
import {
  activeChild,
  chatProvider,
  COALESCE_MS,
  isOpenCommitment,
  watchedPr,
  type BotChildLaunch,
  type BotDecision,
  type BotGrant,
  type BotRecord,
} from './botStore.js';
import { childInScope } from './childScope.js';
import { allowedMerges, botGate, botMerges, mayRun } from './childSteps.js';
import { holdHome } from './homeHolds.js';
import { comesAfter } from './lineup.js';
import type { MergeOutcome, MergeSubject } from './prMerge.js';
import { showEvent } from './timeline.js';
import type { BotWatches } from './watches.js';

// Typed decisions (docs/internal/bot-architecture.md 4.4). The functions below
// are the store's rules, applied by BotService inside one commit; BotDecisions
// is the live side that turns the native requests of Home and its children into
// decisions, settles them for the user and spends their grants.

/** How long an approval of a step whose request is gone lets its chat ask for it again. */
const GRANT_TTL_MS = 30 * 60_000;
/** How long a step holds its chat for the user, who may be asleep: Home hears nobody meanwhile, and a child stands still with all that is lined up after it. */
const ANSWER_WAIT_MS = 2 * 60_000;

/** Whether this decision still waits on the user. */
export function awaitsUser(decision: BotDecision, policyRevision: number): boolean {
  return !decision.forHome && isUnanswered(decision, policyRevision);
}

/** A native request whose callback is gone can still be approved, as a grant. */
function isUnanswered(decision: BotDecision, policyRevision: number): boolean {
  if (decision.state === 'open' || decision.state === 'deferred') return true;
  return (
    decision.state === 'stale' &&
    decision.subject.kind === 'native-permission' &&
    decision.policyRevision === policyRevision
  );
}

/** What the user is shown of a decision. */
export function decisionView(decision: BotDecision, policyRevision: number): BotDecisionView {
  const { id, revision, commitmentId, subject, gate, state, settlement, result, createdAt } =
    decision;
  return {
    id,
    revision,
    commitmentId,
    subject,
    gate,
    state,
    awaitsUser: awaitsUser(decision, policyRevision),
    result,
    createdAt,
    ...(settlement && {
      settlement: { by: settlement.by, choice: settlement.choice, at: settlement.at },
    }),
  };
}

/** The open decisions on what `chat` asked to do, the user's and Home's. */
export function decisionsOf(bot: Readonly<BotRecord>, chat: string): BotDecision[] {
  return bot.decisions.filter(
    (decision) =>
      'chat' in decision.subject &&
      decision.subject.chat === chat &&
      isUnanswered(decision, bot.policyRevision),
  );
}

/** Whether Home decides what `chat` asked with this request. */
export function isForHome(bot: Readonly<BotRecord>, chat: string, requestId: string): boolean {
  return decisionsOf(bot, chat).some(
    ({ forHome, subject }) => forHome && 'requestId' in subject && subject.requestId === requestId,
  );
}

/** The child that may act in `chat` now: still bound, and still inside the user's delegation. */
function authorizedChild(bot: Readonly<BotRecord>, chat: string) {
  const child = activeChild(bot, chat);
  return child && childInScope(bot, child) ? child : undefined;
}

/** What binds the steps of `chat` while it may act: a child to its epoch, Home to nothing. */
function bindingOf(bot: Readonly<BotRecord>, chat: string): Pick<BotGrant, 'epoch'> | undefined {
  if (chat === bot.home.activeAppSessionId) return {};
  const child = authorizedChild(bot, chat);
  return child && { epoch: child.epoch };
}

/** Whether the user set how far this child may go, so that they answer for what is beyond it. */
export function isHeldByUser({ autonomyLimit = 'high' }: BotChildLaunch): boolean {
  return autonomyLimit !== 'high';
}

/** What waits for the user, in words they can read. */
export function asked({ subject, commitmentId }: BotDecision): string {
  switch (subject.kind) {
    case 'native-permission':
      return `${commitmentId === undefined ? 'Bot' : 'An agent'} asks to run ${subject.target}`;
    case 'gate-request':
      return `An agent asks to ${subject.action}${subject.command ? ` (${subject.command})` : ''}`;
    case 'merge':
      return `Merge pull request #${String(subject.number)} "${subject.title}" into ${subject.base}`;
    case 'user-choice':
      return subject.question;
    case 'app-use':
      return appUseAsked(commitmentId, subject);
  }
}

/** The same for Home, which has to know whose request it is. */
export function askedBy(decision: BotDecision): string {
  const { subject, bindingEpoch } = decision;
  const isChilds = 'chat' in subject && bindingEpoch !== undefined;
  return isChilds ? `${asked(decision)}, chat ${subject.chat}` : asked(decision);
}

/** Points each open commitment at the first decision it waits on, or releases it once none is left. */
export function refreshBlockers(draft: BotRecord, now: number): void {
  for (const commitment of draft.commitments) {
    if (['verified', 'failed', 'cancelled'].includes(commitment.status)) continue;
    const before = { status: commitment.status, blocker: commitment.blocker };
    const waiting = draft.decisions.find(
      (decision) =>
        decision.commitmentId === commitment.commitmentId &&
        awaitsUser(decision, draft.policyRevision),
    );
    if (waiting) {
      const { subject } = waiting;
      commitment.blocker = {
        text: asked(waiting),
        decisionId: waiting.id,
        ...('chat' in subject && { chat: subject.chat }),
      };
      if (commitment.status === 'ready' || commitment.status === 'running')
        commitment.status = 'needs-user';
    } else if (commitment.blocker) {
      delete commitment.blocker;
      if (commitment.status === 'needs-user')
        commitment.status = commitment.criteriaFrozenAt === undefined ? 'ready' : 'running';
    }
    if (!isDeepStrictEqual(before, { status: commitment.status, blocker: commitment.blocker })) {
      commitment.revision += 1;
      commitment.changedAt = now;
    }
  }
}

/** Takes back a question of Home's own, its card for a merge or a step it put off. Replacing a stopped child, working in a new folder and changing the goal stay the user's to say. */
export function closeQuestion(draft: BotRecord, decisionId: string, now: number): void {
  const decision = draft.decisions.find(({ id }) => id === decisionId);
  if (
    !decision ||
    ('chat' in decision.subject && !decision.putOff) ||
    decision.replaces !== undefined ||
    decision.folder !== undefined ||
    decision.criteriaChange !== undefined
  )
    throw new Error('Only what you asked with ask_user or pr_merge, or put off, can be closed.');
  if (!awaitsUser(decision, draft.policyRevision))
    throw new Error(`That question is already ${decision.state}.`);
  decision.state = 'expired';
  decision.revision += 1;
  refreshBlockers(draft, now);
}

/** Ends a decision nobody needs to answer any more. */
export function expireDecision(draft: BotRecord, decision: BotDecision): void {
  decision.state = 'expired';
  decision.revision += 1;
  dropAsksNotice(draft, decision);
}

/** Home has not heard yet that this waits on the user, and need not any more. */
function dropAsksNotice(draft: BotRecord, { id }: BotDecision): void {
  draft.inbox = draft.inbox.filter(({ key }) => key !== asksKey(id));
}

/** Once the user sets a child's level, what it already asked beyond that waits for them, not Home. */
export function askUserInstead(draft: BotRecord, chat: string, now: number): void {
  for (const decision of decisionsOf(draft, chat)) {
    if (!decision.forHome) continue;
    delete decision.forHome;
    decision.revision += 1;
    dropAsksNotice(draft, decision);
  }
  refreshBlockers(draft, now);
}

/** Takes an open question about an app from the user. BotDecisions.releaseStale then ends it in its chat. */
function withdrawAppUse(decision: BotDecision): void {
  if (decision.subject.kind !== 'app-use') return;
  if (decision.state !== 'open' && decision.state !== 'deferred') return;
  decision.state = 'stale';
  decision.revision += 1;
}

/**
 * A child whose work is done went on without the steps it had asked for, so nobody needs to
 * answer those. What Home put off is still wanted.
 */
export function dropGoneRequests(draft: BotRecord, chat: string, now: number): void {
  for (const decision of draft.decisions) {
    const { state, subject } = decision;
    if (!('chat' in subject) || subject.chat !== chat) continue;
    const isGone =
      subject.kind === 'gate-request'
        ? state === 'open' || state === 'deferred'
        : state === 'stale' && subject.kind === 'native-permission' && !decision.putOff;
    if (isGone) expireDecision(draft, decision);
    else withdrawAppUse(decision);
  }
  refreshBlockers(draft, now);
}

/** Once its pull request is merged or closed, a merge has nothing left to approve. */
export function dropMergeCard(draft: BotRecord, pr: string, now: number): void {
  for (const decision of draft.decisions) {
    const { subject } = decision;
    if (subject.kind !== 'merge' || subject.pr !== pr) continue;
    if (awaitsUser(decision, draft.policyRevision)) expireDecision(draft, decision);
  }
  refreshBlockers(draft, now);
}

/** Queues a decision's outcome for Home, which hears it in its next digest. */
function notifyHome(draft: BotRecord, decision: BotDecision, text: string, now: number): void {
  draft.inbox.push({
    id: randomUUID(),
    source: 'decision',
    commitmentId: decision.commitmentId,
    key: `decision:${decision.id}`,
    text,
    at: now,
  });
  holdHome(draft, 'updates', { until: now + COALESCE_MS });
}

function choiceText(choice: BotDecisionChoice): string {
  if (choice.kind === 'option') return choice.option;
  if (choice.kind === 'answer') return choice.text;
  return choice.kind;
}

/** The user's answer to a question Home asked, delivered to Home with the decision it settles. */
export function answerReachesHome(draft: BotRecord, decision: BotDecision, now: number): void {
  if (decision.subject.kind !== 'user-choice' || decision.state !== 'approved') return;
  const choice = decision.settlement?.choice;
  if (!choice) return;
  notifyHome(
    draft,
    decision,
    `The user answered ${decision.id} "${decision.subject.question}": ${choiceText(choice)}`,
    now,
  );
}

function grantCommand(decision: BotDecision): string | undefined {
  return decision.subject.kind === 'gate-request' ? decision.subject.command : decision.command;
}

function issueGrant(draft: BotRecord, decision: BotDecision, now: number): BotGrant | undefined {
  const { subject } = decision;
  const command = grantCommand(decision);
  if (!('chat' in subject) || !command) return undefined;
  const binding = bindingOf(draft, subject.chat);
  if (
    !binding ||
    binding.epoch !== decision.bindingEpoch ||
    decision.policyRevision !== draft.policyRevision
  )
    return undefined;
  const grant: BotGrant = {
    decisionId: decision.id,
    chat: subject.chat,
    ...binding,
    policyRevision: draft.policyRevision,
    command,
    expiresAt: now + GRANT_TTL_MS,
    state: 'issued',
  };
  draft.grants.push(grant);
  return grant;
}

/**
 * What answering a request in place did: `settled` it answered, `unheard` it
 * answered a question about an app that no call waited on any more, `gone`
 * nothing waited on it so nothing was sent, `uncertain` it may have reached the
 * provider (a crash or an error mid hand-over).
 */
export type CallbackOutcome = 'settled' | 'unheard' | 'gone' | 'uncertain';

/**
 * An answer about an app that found its question still open. One that did not
 * allows nothing, now or later: the agent asks again.
 */
function finishAppUse(
  draft: BotRecord,
  decision: BotDecision,
  subject: AppUse,
  callback: CallbackOutcome,
  now: number,
): void {
  if (callback !== 'settled' && callback !== 'unheard') {
    decision.result = 'callback-gone';
    expireDecision(draft, decision);
    return;
  }
  const outcome = outcomeOf(decision);
  decision.result = 'callback-settled';
  decision.state = outcome === 'refuse' ? 'denied' : 'approved';
  decision.revision += 1;
  if (callback === 'unheard')
    notifyHome(draft, decision, lateAnswer(decision, subject, outcome), now);
}

/** Records what became of a merge the user approved, for them and for Home. */
function finishMerge(
  draft: BotRecord,
  decision: BotDecision,
  subject: MergeSubject,
  outcome: MergeOutcome,
  at: number,
): void {
  const name = `#${String(subject.number)}`;
  const shown = {
    merged: `Merged ${name} into ${subject.base}.`,
    'not-merged': `${name} was not merged.`,
    'merge-unconfirmed': `The merge of ${name} is not confirmed.`,
  }[outcome.result];
  const text = 'said' in outcome ? `${shown} ${outcome.said}` : shown;
  const { commitmentId } = decision;
  decision.result = outcome.result;
  if (commitmentId) showEvent(draft, { commitmentId, at, kind: 'pr', text }, shown);
  const question = asked(decision);
  notifyHome(draft, decision, `The user approved ${decision.id}: ${question}. ${text}`, at);
}

/**
 * Records what settling a permission or gate did. A native request answered in
 * place is `callback-settled`. An approval whose request is surely gone becomes
 * a one-shot grant for its exact command, or `refused` when its child no longer
 * holds that binding or the request was not one exact command. An approval that
 * may already have run never becomes a grant. Home hears every outcome its
 * child cannot simply carry on from.
 */
export function finishSettlement(
  draft: BotRecord,
  decision: BotDecision,
  callback: CallbackOutcome | MergeOutcome,
  now: number,
): void {
  dropAsksNotice(draft, decision);
  if (decision.subject.kind === 'app-use' && typeof callback === 'string') {
    finishAppUse(draft, decision, decision.subject, callback, now);
    return;
  }
  const approved = decision.settlement?.choice.kind === 'approve';
  const native = decision.subject.kind === 'native-permission';
  decision.state = approved ? 'approved' : 'denied';
  decision.revision += 1;
  if (typeof callback === 'object') {
    if (decision.subject.kind === 'merge')
      finishMerge(draft, decision, decision.subject, callback, now);
    return;
  }
  if (native && callback === 'settled') {
    decision.result = 'callback-settled';
    return;
  }
  if (!approved) {
    decision.result = native ? 'callback-gone' : 'callback-settled';
    notifyHome(draft, decision, `The user denied ${decision.id}: ${askedBy(decision)}.`, now);
    return;
  }
  if (callback === 'uncertain') {
    decision.result = 'callback-gone';
    notifyHome(
      draft,
      decision,
      `The user approved ${decision.id}: ${askedBy(decision)}, but handing the approval over was interrupted, so it may or may not have run. Check whether it did, for a child with chat_read; if it did not and the work still needs it, it has to be asked again.`,
      now,
    );
    return;
  }
  if (decision.voided) {
    decision.result = 'refused';
    notifyHome(
      draft,
      decision,
      `The user paused the work while their approval of ${decision.id} (${askedBy(decision)}) was being applied, so it allows nothing. If the work still needs it once they resume, it has to be asked again.`,
      now,
    );
    return;
  }
  const grant = issueGrant(draft, decision, now);
  if (grant) {
    decision.result = 'grant-issued';
    const until = new Date(grant.expiresAt).toISOString();
    const next =
      grant.epoch === undefined
        ? `Run exactly \`${grant.command}\` now. It may run once, until ${until}.`
        : `${grant.chat} may run \`${grant.command}\` once in its folder until ${until}. Tell it to run it now with chat_message.`;
    notifyHome(
      draft,
      decision,
      `The user approved ${decision.id}: ${askedBy(decision)}. ${next}`,
      now,
    );
    return;
  }
  if (!native && grantCommand(decision) === undefined) {
    decision.result = 'callback-settled';
    notifyHome(
      draft,
      decision,
      `The user approved ${decision.id}: ${askedBy(decision)}. Tell the child to go ahead with chat_message; each step that leaves its folder still asks.`,
      now,
    );
    return;
  }
  decision.result = 'refused';
  notifyHome(
    draft,
    decision,
    `The user approved ${decision.id}, but it can no longer run: the chat that asked was stopped, Bot's policy changed, or the request was not one exact command. If the work still needs it, it has to be asked again.`,
    now,
  );
}

function settleGrant(draft: BotRecord, grant: BotGrant, state: 'used' | 'expired'): void {
  grant.state = state;
  const decision = draft.decisions.find(({ id }) => id === grant.decisionId);
  if (!decision) return;
  decision.result = state === 'used' ? 'grant-used' : 'grant-expired';
  decision.revision += 1;
}

/**
 * Spends the grant that allows exactly this command in this chat, checked
 * again now: its binding epoch, policy revision, expiry, and for a child a
 * commitment the user has not paused, cancelled or closed.
 */
export function spendGrant(draft: BotRecord, chat: string, command: string, now: number): boolean {
  const binding = bindingOf(draft, chat);
  if (!binding) return false;
  // The user still talks to Home while Bot is paused, and a step of Home's own belongs to that.
  if (binding.epoch !== undefined) {
    if (draft.paused) return false;
    const id = activeChild(draft, chat)?.commitmentId;
    const commitment = draft.commitments.find(({ commitmentId }) => commitmentId === id);
    if (!commitment || ['paused', 'verified', 'failed', 'cancelled'].includes(commitment.status))
      return false;
  }
  const grant = draft.grants.find(
    (item) =>
      item.state === 'issued' &&
      item.chat === chat &&
      item.command === command &&
      item.epoch === binding.epoch &&
      item.policyRevision === draft.policyRevision &&
      item.expiresAt > now,
  );
  if (!grant) return false;
  settleGrant(draft, grant, 'used');
  return true;
}

/** Expires every unspent grant of `chat` (a Stop), or with no chat every grant past its time. */
export function expireGrants(draft: BotRecord, now: number, chat?: string): void {
  for (const grant of draft.grants) {
    if (grant.state !== 'issued') continue;
    if (chat === undefined ? grant.expiresAt <= now : grant.chat === chat)
      settleGrant(draft, grant, 'expired');
  }
}

/**
 * A pause ends each approval that has not run yet: its unspent grant, or the one
 * still being applied. A question about an app ends with it, to be asked again.
 */
export function voidApprovals(draft: BotRecord, now: number, commitmentId?: string): void {
  for (const decision of draft.decisions) {
    if (commitmentId !== undefined && decision.commitmentId !== commitmentId) continue;
    if (decision.state === 'settling') decision.voided = true;
    withdrawAppUse(decision);
    const grant = draft.grants.find(
      ({ decisionId, state }) => decisionId === decision.id && state === 'issued',
    );
    if (grant) settleGrant(draft, grant, 'expired');
  }
}

/**
 * A policy edit takes every open request from the user: what was asked under
 * the old policy is asked again under the new one. A live native request is
 * cancelled by BotDecisions.releaseStale, so its child is not left blocked.
 */
export function stalePolicyDecisions(draft: BotRecord, now: number): void {
  for (const decision of draft.decisions) {
    if (decision.subject.kind === 'user-choice') continue;
    // One that was put off would only stand as stale already.
    if (decision.putOff && isUnanswered(decision, decision.policyRevision))
      expireDecision(draft, decision);
    else if (decision.state === 'open' || decision.state === 'deferred') {
      decision.state = 'stale';
      decision.revision += 1;
    } else continue;
    notifyHome(
      draft,
      decision,
      `Bot's policy changed, so ${decision.id} (${askedBy(decision)}) was withdrawn from the user. If the work still needs it, it has to be asked again.`,
      now,
    );
  }
  refreshBlockers(draft, now);
}

/**
 * A request nothing waits on any more. A child's native one can only be approved
 * as a grant now, and Home's own, unless it was put off, has ended with the turn that asked. A question
 * about an app has ended, and Home hears the answer the user gave it in Settings
 * (`inSettings`) when no call of the agent waited for that.
 */
export function endRequest(
  draft: BotRecord,
  decision: BotDecision,
  now: number,
  inSettings?: AppAnswer,
): void {
  const { subject } = decision;
  if (!['open', 'deferred', 'stale'].includes(decision.state)) return;
  if (subject.kind === 'app-use') {
    expireDecision(draft, decision);
    if (inSettings) notifyHome(draft, decision, lateAnswer(decision, subject, inSettings), now);
    return;
  }
  if (subject.kind !== 'native-permission' || decision.callbackGone) return;
  if (decision.bindingEpoch === undefined || decision.forHome) {
    expireDecision(draft, decision);
    return;
  }
  loseCallback(decision);
}

/** Leaves a request with the user that nothing waits on any more, so that a yes becomes a grant. */
function loseCallback(decision: BotDecision): void {
  if (decision.state === 'open') decision.state = 'stale';
  decision.callbackGone = true;
  decision.revision += 1;
}

/** Whether Home's own turn stands still until this step of it is answered. */
export function holdsHome({ subject, commitmentId, callbackGone }: BotDecision): boolean {
  return subject.kind === 'native-permission' && commitmentId === undefined && !callbackGone;
}

/** Who had a chat go on without its step: Home, the user who wrote to it or chose later, or nobody in time. */
export type PutOffBy = 'home' | 'user' | 'time';

/**
 * Lets the chat go on without a step that waits on the user. The card stays, and a yes to it
 * lets that exact command run once. What is no command can only be asked again, so its card
 * closes. False once the user has settled it.
 */
export function putOff(
  draft: BotRecord,
  decision: BotDecision,
  by: PutOffBy,
  now: number,
): boolean {
  if (decision.callbackGone || (decision.state !== 'open' && decision.state !== 'deferred'))
    return false;
  const { id, command } = decision;
  if (command) {
    loseCallback(decision);
    decision.putOff = true;
    dropAsksNotice(draft, decision);
  } else expireDecision(draft, decision);
  if (by === 'home') return true;
  const isHomes = decision.bindingEpoch === undefined;
  const cardStays = command
    ? 'Its card stays with them, and you hear when they answer: do not ask for it again.'
    : 'Its card is closed. Ask for it again once they are back.';
  const next = isHomes
    ? `It did not run, and your turn went on. ${cardStays} Go on with everything that can do without it.`
    : afterPutOff(decision);
  const why =
    by === 'user'
      ? 'The user is here but has not answered'
      : 'The user may be away and has not answered';
  notifyHome(
    draft,
    decision,
    `${why} ${id} (${askedBy(decision)}) yet, so it was put off. That is no refusal. ${next}`,
    now,
  );
  return true;
}

/** What Home does about a child's step that was put off. */
export function afterPutOff({ id, command }: BotDecision): string {
  const later = command
    ? `its card (${id}) stays with the user: you hear when they answer, and have the child run it then. Take the card back with close_question if nobody needs it any more`
    : 'its card is closed, since only a command can run later on a yes. Have it asked for again once the user is back';
  return `The step did not run, and ${later}. Tell the child with chat_message now that the step is put off, not its to wait for, and to finish the rest and report done, so that what comes after it starts. Name what the step held that needs no yes, such as a push to an integration branch in the same command, and have it do that by itself. Never run the step yourself.`;
}

/** A new chat takes Home's place, so what the old one asked and what it may still run end with it. */
export function endHomeSteps(draft: BotRecord, now: number): void {
  const chat = draft.home.activeAppSessionId;
  if (chat === undefined) return;
  for (const decision of decisionsOf(draft, chat)) {
    if (!decision.putOff) continue;
    expireDecision(draft, decision);
    notifyHome(
      draft,
      decision,
      `${askedBy(decision)} (${decision.id}) was withdrawn from the user, because your chat was renewed before they answered. If the work still needs it, ask again.`,
      now,
    );
  }
  expireGrants(draft, now, chat);
}

/** What may have come of a settlement an earlier run did not finish. */
function interrupted({ subject, settlement, callbackGone }: BotDecision) {
  if (subject.kind === 'merge' && settlement?.choice.kind === 'approve')
    return {
      result: 'merge-unconfirmed' as const,
      said: 'DROIDEX stopped while it was being merged. Check it with pr_status.',
    };
  return subject.kind === 'native-permission' && !callbackGone ? 'uncertain' : 'gone';
}

/**
 * At boot every native callback an earlier run held is gone. A settlement
 * interrupted between its recorded choice and its result finishes from the
 * choice: one whose callback was already gone surely sent nothing, while one
 * whose callback was live may have been answered before the crash, so it is
 * never granted again. Open requests turn stale, and questions about an app
 * end; grants past their time expire. Requests this run already raised keep
 * their callbacks.
 */
export function recoverDecisions(draft: BotRecord, now: number, runId: number): void {
  for (const decision of draft.decisions) {
    const { subject } = decision;
    if ('runtime' in subject && subject.runtime === runId) continue;
    if (decision.state === 'settling') {
      finishSettlement(draft, decision, interrupted(decision), now);
    } else endRequest(draft, decision, now);
  }
  expireGrants(draft, now);
  refreshBlockers(draft, now);
}

/** What the chats' own request handling and computer use expose for Bot to settle what its chats ask. */
export interface BotInteractionPort {
  pendingApprovals(appSessionId: string): ProviderApprovalRequest[];
  respondToApproval(appSessionId: string, requestId: string, outcome: string): Promise<boolean>;
  /** An open chat of the user's own, and nothing for any other chat. */
  userChat(appSessionId: string): { cwd: string; isPlanning: boolean } | undefined;
  /** Leaves a line in a chat, for the user to see there. */
  note(appSessionId: string, text: string): void;
  isQuestionPending(appSessionId: string, requestId: string): boolean;
  /** Records the answer in the chat's history as Bot's `deliveryId`, then hands it over if still current. */
  answerQuestion(
    appSessionId: string,
    requestId: string,
    answers: { index: number; question: string; answer: string }[],
    deliveryId: string,
    isCurrent: () => boolean,
  ): Promise<boolean>;
  appQuestion(requestId: string): ReturnType<ComputerUse['question']>;
  /** Follows what the user typed to Bot about using an app from now on, and passes on each change to show. */
  followUser(text: string, show: (change: string) => Promise<void>): void;
}

/** The durable record that `chat` asked native question `requestId`, written with Home's notice of it. */
function nativeQuestionKey(chat: string, requestId: string) {
  const actionId = `question:${chat}:${requestId}`;
  return { actionId, fingerprint: actionId };
}

/** Home's notice that a child waits on the user for this decision. */
export function asksKey(decisionId: string): string {
  return `asks:${decisionId}`;
}

/** Asking for the same thing again is the same decision. */
export function decisionIdFor(...asked: (string | number)[]): string {
  const digest = createHash('sha256').update(JSON.stringify(asked)).digest('hex');
  return `d_${digest.slice(0, 32)}`;
}

/**
 * The live side of decisions. A native request of Home or a writer child, and any
 * Bot chat's question about using an app, becomes the user's decision, unless no
 * gate holds what the child asks: that one is Home's (`forHome`). The user's
 * settlement answers it in place, or a native one as a grant when its callback
 * is gone.
 */
export class BotDecisions {
  private readonly questions = new Map<string, SessionQuestion>();
  /** What ends the wait of each step that asks the user. */
  private readonly waits = new Set<NodeJS.Timeout>();

  constructor(
    private readonly service: BotService,
    private readonly interactions: BotInteractionPort,
    /** This sidecar run, which holds every native callback a decision names. */
    private readonly runId: number,
    private readonly mergePr: BotWatches['mergePr'],
    private readonly gh: GhRunner = ghRunner(),
  ) {}

  /** Whether `chat` is or was Bot's, a child or Home itself. */
  private isBots(chat: string): boolean {
    return this.service.peek((bot) => chatProvider(bot, chat) !== undefined);
  }

  /** A native permission request of Home or a child that no rule or grant let through. */
  async approvalRequested(chat: string, requestId: string): Promise<void> {
    const pending = () =>
      this.interactions
        .pendingApprovals(chat)
        .find(({ request }) => request.requestId === requestId);
    const approval = pending();
    if (approval?.request.app) {
      await this.appUseRequested(chat, approval.request, approval.request.app);
      return;
    }
    // Ordinary chats and Project workers answer their own requests.
    const provider = this.service.peek((bot) => chatProvider(bot, chat));
    if (!approval || !provider) return;
    const actor = this.actorIn(chat);
    if (!actor) {
      await this.interactions.respondToApproval(chat, requestId, 'cancel');
      return;
    }
    const { own, binding } = actor;
    const classified = botGate(approval, own);
    const gate = typeof classified === 'object' ? classified.kind : undefined;
    // Its guide says that DROIDEX watches the PR, so the user is not asked.
    if (watchesCi(approval)) {
      await this.interactions.respondToApproval(chat, requestId, 'refuse');
      return;
    }
    const merges = botMerges(approval, own);
    const isUngated = merges !== undefined && (await mergesElsewhere(this.gh, merges));
    // It can end while GitHub is asked, and then nothing would close a card for it.
    if (!pending()) return;
    if (isUngated && this.allowedMerges(chat, approval)) {
      await this.interactions.respondToApproval(chat, requestId, 'proceed_once');
      return;
    }
    const child = this.service.peek((bot) => authorizedChild(bot, chat));
    const forHome = isUngated && child !== undefined && !isHeldByUser(child);
    const command = singleShellCommand(approval, { worktree: own.cwd, provider });
    const isHomes = binding.commitmentId === undefined;
    const { title, detail } = approval.request;
    const target = command ?? (detail.trim() || title);
    // Some harnesses title a command with its own first words, which say nothing more.
    const named = title.trim().replace(/\s*(?:…|\.{3})$/, '');
    const reason = target.startsWith(named) ? undefined : title.trim();
    const step = `${target}${reason ? `, because: ${reason}` : ''}`;
    const notice = ({ id }: BotDecision) =>
      forHome
        ? `Child ${chat} asks you whether it may run ${step}. Its autonomy does not cover that. Answer with session_approval: sessionId ${chat}, requestId ${requestId}, and allow or deny.`
        : `Child ${chat} waits for the user to decide (${id}) whether it may run ${step}. They see the request, and the child stands still until they answer, for two minutes at most.${this.behind(chat)} Then it is put off by itself and you hear how to go on. If you know they are away, put it off now: deny it with session_approval (sessionId ${chat}, requestId ${requestId}).${command ? ' Its card stays with them for a yes later.' : ''}`;
    const id = decisionIdFor(chat, this.runId, requestId);
    await this.service.openDecision(
      {
        id,
        ...binding,
        ...(gate && { gate }),
        subject: {
          kind: 'native-permission',
          chat,
          requestId,
          runtime: this.runId,
          target,
          ...(reason && { reason }),
        },
        ...(command && { command }),
        ...(forHome && { forHome }),
      },
      () => {
        if (!isDeepStrictEqual(this.actorIn(chat)?.binding, binding))
          throw new Error(
            'This Bot chat was stopped or lost its delegation before its request was recorded.',
          );
      },
      // Home knows what it asked for itself.
      isHomes ? undefined : notice,
    );
    if (forHome) return;
    const wait = setTimeout(() => {
      this.waits.delete(wait);
      this.putOff(id, chat, requestId, 'time').catch((error: unknown) => {
        console.error('Bot could not go on without an answer', error);
      });
    }, ANSWER_WAIT_MS).unref();
    this.waits.add(wait);
  }

  /** Names what is lined up after `chat`, which stands still with it. */
  private behind(chat: string): string {
    const waiting = this.service.peek((bot) =>
      bot.lineup
        .filter(({ after }) => comesAfter(bot, after, chat))
        .map(({ input }) => input.title),
    );
    return waiting.length > 0 ? ` So does what is lined up after it: ${waiting.join(', ')}.` : '';
  }

  private async putOff(id: string, chat: string, requestId: string, by: PutOffBy): Promise<void> {
    if (await this.service.putOff(id, by))
      await this.interactions.respondToApproval(chat, requestId, 'refuse');
  }

  /** Has Home's turn go on, as when the user writes to it. A step whose card would close keeps it for now. */
  async freeHome(): Promise<void> {
    for (const decision of this.service.peek(({ decisions }) => [...decisions]))
      await this.freeHomeOf(decision);
  }

  private async freeHomeOf(decision: BotDecision): Promise<void> {
    const { id, subject, command } = decision;
    if (command && holdsHome(decision) && 'requestId' in subject)
      await this.putOff(id, subject.chat, subject.requestId, 'user');
  }

  /** At shutdown: no step is put off any more. */
  stop(): void {
    for (const wait of this.waits) clearTimeout(wait);
    this.waits.clear();
  }

  /** A question about using an app, from a child or from Home itself. No level, rule or grant answers it. */
  private async appUseRequested(
    chat: string,
    { requestId, detail, access }: PermissionRequest,
    app: NonNullable<PermissionRequest['app']>,
  ): Promise<void> {
    if (!this.isBots(chat)) return;
    const asker = this.service.peek((bot) => askerIn(bot, chat));
    if (!asker) {
      await this.interactions.respondToApproval(chat, requestId, 'cancel');
      return;
    }
    const subject = {
      kind: 'app-use' as const,
      chat,
      requestId,
      runtime: this.runId,
      app,
      // The reason has a field of its own.
      does: access ? detail.split('\n')[0] : detail,
      ...(access && { access }),
    };
    const why = access?.reason ? `, because: ${access.reason}` : '';
    const notice = (decision: BotDecision) =>
      `${askedBy(decision)} (${decision.id})${why}. Only the user can allow that, and they see the request. Wait for their answer, or have the child take another way.`;
    try {
      await this.service.openDecision(
        { id: decisionIdFor(chat, this.runId, requestId), ...asker, subject },
        () => {
          if (!this.service.peek((bot) => isDeepStrictEqual(askerIn(bot, chat), asker)))
            throw new Error('This Bot chat was stopped or held before its question was recorded.');
        },
        // Home knows what it asked for itself.
        asker.commitmentId === undefined ? undefined : notice,
      );
    } catch (error) {
      // The user would never see it, and the agent would wait for them.
      await this.interactions.respondToApproval(chat, requestId, 'cancel');
      throw error;
    }
  }

  /**
   * A request stopped waiting: answered, cancelled with its turn, or its chat
   * closed. It queues behind the commit that may still be opening its decision.
   */
  async requestClosed(chat: string, requestId: string): Promise<void> {
    if (!this.isBots(chat)) return;
    // Read now: the agent's call and its question go on without this.
    const question = this.interactions.appQuestion(requestId);
    await this.service.requestGone(
      decisionIdFor(chat, this.runId, requestId),
      question?.isAwaited ? undefined : question?.inSettings,
    );
  }

  /**
   * Tells Home a child's native question and holds it for this run's answer.
   * Who asked it is stored with the notice, so a late answer after a restart
   * still reaches its child, as a framed message. False for any other chat.
   */
  async questionAsked(question: SessionQuestion): Promise<boolean> {
    const { appSessionId: chat, requestId } = question;
    const child = this.service.peek((bot) => activeChild(bot, chat));
    if (!child) return false;
    this.questions.set(requestId, question);
    const asked = question.questions
      .map(({ question: text, options }) =>
        options.length
          ? `${text} (options: ${options.map(({ label }) => label).join(', ')})`
          : text,
      )
      .join(' ');
    await this.service.queueInboxItem(
      {
        source: 'child',
        commitmentId: child.commitmentId,
        text: `Child ${chat} asks ${requestId}: ${asked} Answer it with chat_message and questionId ${requestId}.`,
      },
      Date.now() + COALESCE_MS,
      {
        key: nativeQuestionKey(chat, requestId),
        record: (draft, at) => {
          const event = { commitmentId: child.commitmentId, at, chat, text: asked };
          showEvent(draft, { ...event, kind: 'question' }, 'An agent asked Bot a question.');
        },
      },
    );
    return true;
  }

  /**
   * Whether `questionId` is a native question `chat` asked, answered or not.
   * A permission request is never a question, so naming one is refused and it
   * keeps waiting; another chat's question is too.
   */
  isNativeQuestion(chat: string, questionId: string): boolean {
    const permission =
      this.interactions.pendingApprovals(chat).some((a) => a.request.requestId === questionId) ||
      this.service.peek(({ decisions }) =>
        decisions.some(
          ({ id, subject }) =>
            id === questionId || ('requestId' in subject && subject.requestId === questionId),
        ),
      );
    if (permission)
      throw new Error(
        this.service.peek((bot) => isForHome(bot, chat, questionId))
          ? `${questionId} is a step it asks to take. Answer it with session_approval.`
          : `${questionId} is a permission request; only the user can answer it, and it waits for them as a decision.`,
      );
    const own = nativeQuestionKey(chat, questionId).actionId;
    const asked = this.service.peek(({ intents }) =>
      intents.find(
        ({ actionId }) => actionId.startsWith('question:') && actionId.endsWith(`:${questionId}`),
      ),
    );
    if (asked && asked.actionId !== own)
      throw new Error(`${questionId} is another chat's question, not ${chat}'s.`);
    return asked !== undefined;
  }

  /** Answers `chat`'s native question in place; false when nothing waits on it any more. */
  async answerQuestion(
    chat: string,
    questionId: string,
    text: string,
    deliveryId: string,
    isCurrent: () => boolean,
  ): Promise<boolean> {
    const question = this.questions.get(questionId);
    if (question?.appSessionId !== chat || !this.interactions.isQuestionPending(chat, questionId))
      return false;
    const answers = question.questions.map(({ index, question: asked }) => ({
      index,
      question: asked,
      answer: text,
    }));
    return await this.interactions.answerQuestion(chat, questionId, answers, deliveryId, isCurrent);
  }

  /** Cancels each live request that was withdrawn from the user, so no chat stays blocked on it. */
  async releaseStale(): Promise<void> {
    const withdrawn = this.service.peek(({ decisions }) =>
      decisions.flatMap(({ id, state, callbackGone, subject }) =>
        state === 'stale' && !callbackGone && 'runtime' in subject && subject.runtime === this.runId
          ? [{ id, chat: subject.chat, requestId: subject.requestId }]
          : [],
      ),
    );
    for (const { id, chat, requestId } of withdrawn) {
      await this.interactions.respondToApproval(chat, requestId, 'cancel');
      await this.service.requestGone(id);
    }
  }

  /** The user's choice, recorded before anything it decides runs; a repeated event replays its result. */
  async settle(
    decisionId: string,
    revision: number,
    choice: BotDecisionChoice,
    eventId: string,
  ): Promise<BotDecision> {
    const { decision, started } = await this.service.beginDecisionSettlement(
      decisionId,
      revision,
      { by: 'user', eventId },
      choice,
    );
    const { subject } = decision;
    // Later means that Home need not wait for it either.
    if (decision.state === 'deferred') await this.freeHomeOf(decision);
    if (!started || decision.state !== 'settling') return decision;
    const outcome =
      subject.kind === 'merge' && choice.kind === 'approve'
        ? await this.merge(decision, subject)
        : await this.answerInPlace(decision);
    return this.service.finishDecisionSettlement(decisionId, decision.revision, eventId, outcome);
  }

  private async merge(
    { id, commitmentId, policyRevision }: BotDecision,
    subject: MergeSubject,
  ): Promise<MergeOutcome> {
    const requireCurrent = () => {
      const holds = this.service.peek(
        (bot) =>
          policyRevision === bot.policyRevision &&
          bot.decisions.some((item) => item.id === id && !item.voided) &&
          bot.commitments.some(
            (item) => item.commitmentId === commitmentId && isOpenCommitment(item),
          ),
      );
      if (!holds)
        throw new Error('The user paused or closed the work, or changed its rules, first.');
    };
    return this.mergePr(subject, requireCurrent).catch((error: unknown) => ({
      result: 'not-merged',
      said: errMsg(error),
    }));
  }

  private async answerInPlace(decision: BotDecision): Promise<CallbackOutcome> {
    const { subject, bindingEpoch } = decision;
    if (!('runtime' in subject) || decision.callbackGone || subject.runtime !== this.runId)
      return 'gone';
    const { chat, requestId } = subject;
    const outcome = outcomeOf(decision);
    const bound = this.service.peek((bot) => {
      const binding = bindingOf(bot, chat);
      const isVoided = bot.decisions.find(({ id }) => id === decision.id)?.voided === true;
      return binding !== undefined && binding.epoch === bindingEpoch && !isVoided;
    });
    try {
      if (outcome !== 'refuse' && !bound) {
        await this.interactions.respondToApproval(chat, requestId, 'cancel');
        return 'gone';
      }
      const isUnheard =
        subject.kind === 'app-use' && !this.interactions.appQuestion(requestId)?.isAwaited;
      const settled = await this.interactions.respondToApproval(chat, requestId, outcome);
      if (!settled) return 'gone';
      return isUnheard ? 'unheard' : 'settled';
    } catch (error) {
      // It may have reached the provider before it failed, so it never becomes a grant.
      console.error(`Bot could not answer ${subject.chat}'s request ${subject.requestId}`, error);
      return 'uncertain';
    }
  }

  private activeWriterChild(chat: string) {
    return this.service.peek((bot) => {
      if (bot.paused) return undefined;
      const current = authorizedChild(bot, chat);
      if (current?.kind !== 'implement') return undefined;
      const commitment = bot.commitments.find(
        ({ commitmentId }) => commitmentId === current.commitmentId,
      );
      if (
        !commitment ||
        ['paused', 'verified', 'failed', 'cancelled'].includes(commitment.status)
      ) {
        return undefined;
      }
      return current;
    });
  }

  /** Section 4.3: the steps Home or a writer child takes by itself, each allowed once with no wake or decision. */
  allowStep(chat: string, approval: ProviderApprovalRequest): boolean {
    return this.allowedMerges(chat, approval)?.length === 0;
  }

  /** What a step merges, when only that can keep it from running by itself. */
  private allowedMerges(chat: string, approval: ProviderApprovalRequest) {
    // Autonomy says nothing about the user's apps.
    if (approval.request.app) return undefined;
    const home = this.homeOwn(chat);
    if (home) return allowedMerges(approval, home, HOME_AUTONOMY);
    const child = this.activeWriterChild(chat);
    // A new level holds from the next step, before the chat itself has taken it.
    return child && allowedMerges(approval, this.ownOf(child), (child.pending ?? child).autonomy);
  }

  /** Whether no gate holds this command of a writer child, so it asks nobody before it runs it. */
  async isUngated(child: BotChildLaunch, command: string): Promise<boolean> {
    const request = { kind: 'exec' as const, raw: { command } };
    const merges = botMerges({ request, confirmationType: 'exec' }, this.ownOf(child));
    return merges !== undefined && (await mergesElsewhere(this.gh, merges));
  }

  private ownOf({ appSessionId, workspace }: BotChildLaunch) {
    return { ...workspace, pr: this.service.peek((bot) => watchedPr(bot, appSessionId)) };
  }

  /** What is `chat`'s own while it may act, and what its request is bound to: a child's to its commitment, Home's to nothing. */
  private actorIn(chat: string) {
    const child = this.service.peek((bot) => authorizedChild(bot, chat));
    const own = child ? this.ownOf(child) : this.homeOwn(chat);
    const binding: Pick<BotDecision, 'commitmentId' | 'bindingEpoch'> = child
      ? { commitmentId: child.commitmentId, bindingEpoch: child.epoch }
      : {};
    return own && { own, binding };
  }

  /** The folder Home works in, while `chat` is Home. */
  private homeOwn(chat: string) {
    return this.service.peek(({ home, homeFolder }) =>
      chat === home.activeAppSessionId && homeFolder !== undefined
        ? { cwd: homeFolder }
        : undefined,
    );
  }

  /** Runs the steps that wait on the user and that the child's new level allows. */
  async allowWaiting(chat: string): Promise<void> {
    for (const approval of this.interactions.pendingApprovals(chat)) {
      const { requestId } = approval.request;
      if (!(await mayRun(this.gh, () => this.allowedMerges(chat, approval)))) continue;
      // The user may have answered it meanwhile, and then their answer stands.
      if (await this.service.withdrawDecision(decisionIdFor(chat, this.runId, requestId)))
        await this.interactions.respondToApproval(chat, requestId, 'proceed_once');
    }
  }

  /** SessionInteractions asks before a step of Home or a writer child waits on the user: a grant may let it run once. */
  consumeGrant(chat: string, approval: ProviderApprovalRequest): Promise<boolean> | undefined {
    const own = this.actorIn(chat)?.own;
    const provider = this.service.peek((bot) => chatProvider(bot, chat));
    if (!own || !provider) return undefined;
    const command = singleShellCommand(approval, { worktree: own.cwd, provider });
    if (!command) return undefined;
    const issued = this.service.peek(({ grants }) =>
      grants.some(
        (grant) => grant.state === 'issued' && grant.chat === chat && grant.command === command,
      ),
    );
    return issued ? this.service.spendGrant(chat, command) : undefined;
  }
}
