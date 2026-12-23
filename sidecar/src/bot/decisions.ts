import { createHash, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type { BotDecisionChoice, BotDecisionView, SessionQuestion } from '@droidex/protocol';
import { singleShellCommand, watchesCi } from '../projects/gateApproval.js';
import type { ProviderApprovalRequest } from '../providers/interactions.js';
import { errMsg } from '../errors.js';
import type { BotService } from './BotService.js';
import {
  activeChild,
  COALESCE_MS,
  isOpenCommitment,
  watchedPr,
  type BotChildLaunch,
  type BotDecision,
  type BotGrant,
  type BotRecord,
} from './botStore.js';
import { childInScope } from './childScope.js';
import { allowBotChildStep, childGate } from './childSteps.js';
import { holdHome } from './homeHolds.js';
import type { MergeOutcome, MergeSubject } from './prMerge.js';
import { showEvent } from './timeline.js';
import type { BotWatches } from './watches.js';

// Typed decisions (docs/internal/bot-architecture.md 4.4). The functions below
// are the store's rules, applied by BotService inside one commit; BotDecisions
// is the live side that turns a child's native requests into decisions,
// settles them for the user and spends their grants.

/** How long an approval of a step whose request is gone lets the child ask for it again. */
const GRANT_TTL_MS = 30 * 60_000;

/** Whether this decision still waits on the user. A native request whose callback is gone can still be approved, as a grant. */
export function awaitsUser(decision: BotDecision, policyRevision: number): boolean {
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

/** The user's open decisions on what `chat` asked to do. */
export function decisionsOf(bot: Readonly<BotRecord>, chat: string): BotDecision[] {
  return bot.decisions.filter(
    (decision) =>
      'chat' in decision.subject &&
      decision.subject.chat === chat &&
      awaitsUser(decision, bot.policyRevision),
  );
}

/** The child that may act in `chat` now: still bound, and still inside the user's delegation. */
function authorizedChild(bot: Readonly<BotRecord>, chat: string) {
  const child = activeChild(bot, chat);
  return child && childInScope(bot, child) ? child : undefined;
}

/** Whether `chat` is a child Bot started, whether or not it may still act. */
function isBotChild(bot: Readonly<BotRecord>, chat: string): boolean {
  return bot.intents.some(({ child }) => child?.appSessionId === chat);
}

/** What waits for the user, in words they can read. */
export function asked({ subject }: BotDecision): string {
  switch (subject.kind) {
    case 'native-permission':
      return `A child asks to run ${subject.target}`;
    case 'gate-request':
      return `A child asks to ${subject.action}${subject.command ? ` (${subject.command})` : ''}`;
    case 'merge':
      return `Merge pull request #${String(subject.number)} "${subject.title}" into ${subject.base}`;
    case 'user-choice':
      return subject.question;
  }
}

/** The same for Home, which has to know whose request it is. */
export function askedBy(decision: BotDecision): string {
  const { subject } = decision;
  return 'chat' in subject ? `${asked(decision)}, chat ${subject.chat}` : asked(decision);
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

/** Takes back a question of Home's own, or its card for a merge. Replacing a stopped child and changing the goal stay the user's to say. */
export function closeQuestion(draft: BotRecord, decisionId: string, now: number): void {
  const decision = draft.decisions.find(({ id }) => id === decisionId);
  if (
    !decision ||
    'chat' in decision.subject ||
    decision.replaces !== undefined ||
    decision.criteriaChange !== undefined
  )
    throw new Error('Only what you asked with ask_user or pr_merge can be closed.');
  if (!awaitsUser(decision, draft.policyRevision))
    throw new Error(`That question is already ${decision.state}.`);
  decision.state = 'expired';
  decision.revision += 1;
  refreshBlockers(draft, now);
}

/** A child whose work is done went on without the steps it had asked for, so nobody needs to answer those. */
export function dropGoneRequests(draft: BotRecord, chat: string, now: number): void {
  for (const decision of draft.decisions) {
    const { state, subject } = decision;
    if (state !== 'stale' || subject.kind !== 'native-permission' || subject.chat !== chat)
      continue;
    decision.state = 'expired';
    decision.revision += 1;
    draft.inbox = draft.inbox.filter(({ key }) => key !== asksKey(decision.id));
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
  const child = authorizedChild(draft, subject.chat);
  if (
    !child ||
    child.epoch !== decision.bindingEpoch ||
    decision.policyRevision !== draft.policyRevision
  )
    return undefined;
  const grant: BotGrant = {
    decisionId: decision.id,
    chat: subject.chat,
    epoch: child.epoch,
    policyRevision: draft.policyRevision,
    command,
    expiresAt: now + GRANT_TTL_MS,
    state: 'issued',
  };
  draft.grants.push(grant);
  return grant;
}

/**
 * What answering a native request in place did: `settled` it answered,
 * `gone` nothing waited on it so nothing was sent, `uncertain` it may have
 * reached the provider (a crash or an error mid hand-over).
 */
export type CallbackOutcome = 'settled' | 'gone' | 'uncertain';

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
  decision.result = outcome.result;
  showEvent(draft, { commitmentId: decision.commitmentId, at, kind: 'pr', text }, shown);
  notifyHome(draft, decision, `The user approved ${decision.id}: ${asked(decision)}. ${text}`, at);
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
      `The user approved ${decision.id}: ${askedBy(decision)}, but handing the approval over was interrupted, so it may or may not have run. Check with chat_read; if it did not run and the work still needs it, have the child ask again.`,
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
    notifyHome(
      draft,
      decision,
      `The user approved ${decision.id}: ${askedBy(decision)}. ${grant.chat} may run \`${grant.command}\` once in its worktree until ${new Date(grant.expiresAt).toISOString()}. Tell it to run it now with chat_message.`,
      now,
    );
    return;
  }
  if (!native && grantCommand(decision) === undefined) {
    decision.result = 'callback-settled';
    notifyHome(
      draft,
      decision,
      `The user approved ${decision.id}: ${askedBy(decision)}. Tell the child to go ahead with chat_message; each step that leaves its worktree still asks.`,
      now,
    );
    return;
  }
  decision.result = 'refused';
  notifyHome(
    draft,
    decision,
    `The user approved ${decision.id}, but it can no longer run: the child was stopped, Bot's policy changed, or the request was not one exact command. If the work still needs it, have the child ask again.`,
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
 * again now: its binding epoch, policy revision, expiry, and a commitment the
 * user has not paused, cancelled or closed.
 */
export function spendGrant(draft: BotRecord, chat: string, command: string, now: number): boolean {
  const child = authorizedChild(draft, chat);
  const commitment = draft.commitments.find(
    ({ commitmentId }) => commitmentId === child?.commitmentId,
  );
  if (
    !child ||
    !commitment ||
    draft.paused ||
    ['paused', 'verified', 'failed', 'cancelled'].includes(commitment.status)
  )
    return false;
  const grant = draft.grants.find(
    (item) =>
      item.state === 'issued' &&
      item.chat === chat &&
      item.command === command &&
      item.epoch === child.epoch &&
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

/** A pause ends each approval that has not run yet: its unspent grant, or the one still being applied. */
export function voidApprovals(draft: BotRecord, now: number, commitmentId?: string): void {
  for (const decision of draft.decisions) {
    if (commitmentId !== undefined && decision.commitmentId !== commitmentId) continue;
    if (decision.state === 'settling') decision.voided = true;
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
    if (decision.state !== 'open' && decision.state !== 'deferred') continue;
    decision.state = 'stale';
    decision.revision += 1;
    notifyHome(
      draft,
      decision,
      `Bot's policy changed, so ${decision.id} (${askedBy(decision)}) was withdrawn from the user. If the work still needs it, it has to be asked again.`,
      now,
    );
  }
  refreshBlockers(draft, now);
}

/** A native request nothing waits on any more: it can only be approved as a grant now. */
export function markCallbackGone(decision: BotDecision): void {
  if (decision.subject.kind !== 'native-permission' || decision.callbackGone) return;
  if (!['open', 'deferred', 'stale'].includes(decision.state)) return;
  if (decision.state === 'open') decision.state = 'stale';
  decision.callbackGone = true;
  decision.revision += 1;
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
 * never granted again. Open requests turn stale; grants past their time
 * expire. Requests this run already raised keep their callbacks.
 */
export function recoverDecisions(draft: BotRecord, now: number, runId: number): void {
  for (const decision of draft.decisions) {
    const { subject } = decision;
    const native = subject.kind === 'native-permission';
    if (native && subject.runtime === runId) continue;
    if (decision.state === 'settling') {
      finishSettlement(draft, decision, interrupted(decision), now);
    } else markCallbackGone(decision);
  }
  expireGrants(draft, now);
  refreshBlockers(draft, now);
}

/** What SessionInteractions exposes for Bot to read and settle its children's requests. */
export interface BotInteractionPort {
  pendingApprovals(appSessionId: string): ProviderApprovalRequest[];
  respondToApproval(appSessionId: string, requestId: string, outcome: string): Promise<boolean>;
  isQuestionPending(appSessionId: string, requestId: string): boolean;
  /** Records the answer in the chat's history as Bot's `deliveryId`, then hands it over if still current. */
  answerQuestion(
    appSessionId: string,
    requestId: string,
    answers: { index: number; question: string; answer: string }[],
    deliveryId: string,
    isCurrent: () => boolean,
  ): Promise<boolean>;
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
 * The live side of decisions. A writer child's native request becomes the
 * user's decision; the user's settlement answers it in place, or as a grant
 * when its callback is gone. Bot answers questions, never permissions.
 */
export class BotDecisions {
  private readonly questions = new Map<string, SessionQuestion>();

  constructor(
    private readonly service: BotService,
    private readonly interactions: BotInteractionPort,
    /** This sidecar run, which holds every native callback a decision names. */
    private readonly runId: number,
    private readonly mergePr: BotWatches['mergePr'],
  ) {}

  /** A child's native permission request that no rule or grant let through. */
  async approvalRequested(chat: string, requestId: string): Promise<void> {
    const approval = this.interactions
      .pendingApprovals(chat)
      .find(({ request }) => request.requestId === requestId);
    // Ordinary chats and Project workers answer their own requests.
    if (!approval || !this.service.peek((bot) => isBotChild(bot, chat))) return;
    const child = this.service.peek((bot) => authorizedChild(bot, chat));
    if (!child) {
      await this.interactions.respondToApproval(chat, requestId, 'cancel');
      return;
    }
    const classified = childGate(approval, this.ownOf(child));
    const gate = typeof classified === 'object' ? classified.kind : undefined;
    const { provider } = child.settings.login;
    // Its guide says that DROIDEX watches the PR, so the user is not asked.
    if (watchesCi(approval)) {
      await this.interactions.respondToApproval(chat, requestId, 'refuse');
      return;
    }
    const command = singleShellCommand(approval, { worktree: child.workspace.cwd, provider });
    const { title, detail } = approval.request;
    const target = command ?? (detail.trim() || title);
    const reason = title.trim() && title !== target ? title.trim() : undefined;
    const { id } = await this.service.openDecision(
      {
        id: decisionIdFor(chat, this.runId, requestId),
        commitmentId: child.commitmentId,
        bindingEpoch: child.epoch,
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
      },
      () => {
        if (this.service.peek((bot) => authorizedChild(bot, chat))?.epoch !== child.epoch)
          throw new Error(
            'This Bot child was stopped or lost its delegation before its request was recorded.',
          );
      },
    );
    await this.service.queueInboxItem(
      {
        source: 'decision',
        commitmentId: child.commitmentId,
        key: asksKey(id),
        text: `Child ${chat} waits for the user to decide (${id}) whether it may run ${target}${reason ? `, because: ${reason}` : ''}. They see the request. Say what it does and what you would do, or have the child take another way.`,
      },
      Date.now() + COALESCE_MS,
    );
  }

  /**
   * A request stopped waiting: answered, cancelled with its turn, or its chat
   * closed. It queues behind the commit that may still be opening its decision.
   */
  async requestClosed(chat: string, requestId: string): Promise<void> {
    if (!this.service.peek((bot) => isBotChild(bot, chat))) return;
    await this.service.requestGone(decisionIdFor(chat, this.runId, requestId));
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
          showEvent(draft, { ...event, kind: 'question' }, 'A child asked Bot a question.');
        },
      },
    );
    return true;
  }

  /**
   * Whether `questionId` is a native question `chat` asked, answered or not.
   * A permission request is never a question, so naming one is refused and it
   * keeps waiting for the user; another chat's question is too.
   */
  isNativeQuestion(chat: string, questionId: string): boolean {
    const permission =
      this.interactions.pendingApprovals(chat).some((a) => a.request.requestId === questionId) ||
      this.service.peek(({ decisions }) =>
        decisions.some(
          ({ id, subject }) =>
            id === questionId ||
            (subject.kind === 'native-permission' && subject.requestId === questionId),
        ),
      );
    if (permission)
      throw new Error(
        `${questionId} is a permission request; only the user can answer it, and it waits for them as a decision.`,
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

  /** Cancels each live request a policy edit withdrew, so no child stays blocked on it. */
  async releaseStale(): Promise<void> {
    const withdrawn = this.service.peek(({ decisions }) =>
      decisions.flatMap(({ id, state, callbackGone, subject }) =>
        state === 'stale' &&
        !callbackGone &&
        subject.kind === 'native-permission' &&
        subject.runtime === this.runId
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
    if (!started || decision.state !== 'settling') return decision;
    const { subject } = decision;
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
    const { subject } = decision;
    if (
      subject.kind !== 'native-permission' ||
      decision.callbackGone ||
      subject.runtime !== this.runId
    )
      return 'gone';
    const approve = decision.settlement?.choice.kind === 'approve';
    const bound = this.service.peek(
      (bot) =>
        authorizedChild(bot, subject.chat)?.epoch === decision.bindingEpoch &&
        bot.decisions.find(({ id }) => id === decision.id)?.voided !== true,
    );
    try {
      if (approve && !bound) {
        await this.interactions.respondToApproval(subject.chat, subject.requestId, 'cancel');
        return 'gone';
      }
      const outcome = approve ? 'proceed_once' : 'refuse';
      const settled = await this.interactions.respondToApproval(
        subject.chat,
        subject.requestId,
        outcome,
      );
      return settled ? 'settled' : 'gone';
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

  /** Section 4.3: the steps a writer child takes by itself, each allowed once with no wake or decision. */
  allowStep(chat: string, approval: ProviderApprovalRequest): boolean {
    const child = this.activeWriterChild(chat);
    if (!child) return false;
    // A new level holds from the next step, before the chat itself has taken it.
    return allowBotChildStep(approval, this.ownOf(child), (child.pending ?? child).autonomy);
  }

  private ownOf({ appSessionId, workspace }: BotChildLaunch) {
    return { ...workspace, pr: this.service.peek((bot) => watchedPr(bot, appSessionId)) };
  }

  /** Runs the steps that wait on the user and that the child's new level allows. */
  async allowWaiting(chat: string): Promise<void> {
    for (const approval of this.interactions.pendingApprovals(chat)) {
      const { requestId } = approval.request;
      if (!this.allowStep(chat, approval)) continue;
      // The user may have answered it meanwhile, and then their answer stands.
      if (await this.service.withdrawDecision(decisionIdFor(chat, this.runId, requestId)))
        await this.interactions.respondToApproval(chat, requestId, 'proceed_once');
    }
  }

  /** SessionInteractions asks before a writer child's step waits on the user: a grant may let it run once. */
  consumeGrant(chat: string, approval: ProviderApprovalRequest): Promise<boolean> | undefined {
    const child = this.service.peek((bot) => authorizedChild(bot, chat));
    if (!child) return undefined;
    const command = singleShellCommand(approval, {
      worktree: child.workspace.cwd,
      provider: child.settings.login.provider,
    });
    if (!command) return undefined;
    const issued = this.service.peek(({ grants }) =>
      grants.some(
        (grant) => grant.state === 'issued' && grant.chat === chat && grant.command === command,
      ),
    );
    return issued ? this.service.spendGrant(chat, command) : undefined;
  }
}
