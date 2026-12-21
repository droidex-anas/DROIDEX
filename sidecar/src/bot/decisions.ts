import { createHash, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type { BotDecisionChoice, SessionQuestion } from '@droidex/protocol';
import { singleShellCommand } from '../projects/gateApproval.js';
import type { ProviderApprovalRequest } from '../providers/interactions.js';
import type { BotService } from './BotService.js';
import { activeChild, type BotDecision, type BotGrant, type BotRecord } from './botStore.js';

// Typed decisions (docs/internal/bot-architecture.md 4.4). The functions below
// are the store's rules, applied by BotService inside one commit; BotDecisions
// is the live side that turns a child's native requests into decisions,
// settles them for the user and spends their grants.

/** How long an approval of a step whose request is gone lets the child ask for it again. */
const GRANT_TTL_MS = 30 * 60_000;
const NOTICE_WINDOW_MS = 500;

/** Whether this decision still waits on the user. A native request whose callback is gone can still be approved, as a grant. */
export function awaitsUser(decision: BotDecision, policyRevision: number): boolean {
  if (decision.state === 'open' || decision.state === 'deferred') return true;
  return (
    decision.state === 'stale' &&
    decision.subject.kind === 'native-permission' &&
    decision.policyRevision === policyRevision
  );
}

function asked({ subject }: BotDecision): string {
  switch (subject.kind) {
    case 'native-permission':
      return `${subject.chat} asks to run ${subject.target}`;
    case 'gate-request':
      return `${subject.chat} asks to ${subject.action}${subject.command ? ` (${subject.command})` : ''}`;
    case 'user-choice':
      return subject.question;
  }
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
        kind: 'decision',
        text: asked(waiting),
        decisionId: waiting.id,
        ...(subject.kind !== 'user-choice' && { chat: subject.chat }),
      };
      if (commitment.status === 'ready' || commitment.status === 'running')
        commitment.status = 'needs-user';
    } else if (commitment.blocker?.kind === 'decision') {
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
  draft.inboxAt = Math.max(draft.inboxAt ?? 0, now + NOTICE_WINDOW_MS);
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
  if (subject.kind === 'user-choice' || !command) return undefined;
  const child = activeChild(draft, subject.chat);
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
 * Records what settling a permission or gate did. A native request answered in
 * place is `callback-settled`. An approval whose request is gone becomes a
 * one-shot grant for its exact command, or `refused` when its child no longer
 * holds that binding or the request was not one exact command. Home hears every
 * outcome its child cannot simply carry on from.
 */
export function finishSettlement(
  draft: BotRecord,
  decision: BotDecision,
  callback: 'settled' | 'gone',
  now: number,
): void {
  const approved = decision.settlement?.choice.kind === 'approve';
  const native = decision.subject.kind === 'native-permission';
  decision.state = approved ? 'approved' : 'denied';
  decision.revision += 1;
  if (native && callback === 'settled') {
    decision.result = 'callback-settled';
    return;
  }
  if (!approved) {
    decision.result = native ? 'callback-gone' : 'callback-settled';
    notifyHome(draft, decision, `The user denied ${decision.id}: ${asked(decision)}.`, now);
    return;
  }
  const grant = issueGrant(draft, decision, now);
  if (grant) {
    decision.result = 'grant-issued';
    notifyHome(
      draft,
      decision,
      `The user approved ${decision.id}: ${asked(decision)}. ${grant.chat} may run \`${grant.command}\` once in its worktree until ${new Date(grant.expiresAt).toISOString()}. Tell it to run it now with chat_message.`,
      now,
    );
    return;
  }
  if (!native && grantCommand(decision) === undefined) {
    decision.result = 'callback-settled';
    notifyHome(
      draft,
      decision,
      `The user approved ${decision.id}: ${asked(decision)}. Tell the child to go ahead with chat_message; each step that leaves its worktree still asks.`,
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
  const child = activeChild(draft, chat);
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

/** A native request nothing waits on any more: it can only be approved as a grant now. */
export function markCallbackGone(decision: BotDecision): void {
  if (decision.subject.kind !== 'native-permission' || decision.callbackGone) return;
  if (decision.state !== 'open' && decision.state !== 'deferred') return;
  if (decision.state === 'open') decision.state = 'stale';
  decision.callbackGone = true;
  decision.revision += 1;
}

/**
 * At boot every native callback an earlier run held is gone. A settlement
 * interrupted between its recorded choice and its result finishes from the
 * choice; open requests turn stale; grants past their time expire. Requests
 * this run already raised keep their callbacks.
 */
export function recoverDecisions(draft: BotRecord, now: number, runId: number): void {
  for (const decision of draft.decisions) {
    if (decision.subject.kind === 'native-permission' && decision.subject.runtime === runId)
      continue;
    if (decision.state === 'settling') finishSettlement(draft, decision, 'gone', now);
    else markCallbackGone(decision);
  }
  expireGrants(draft, now);
  refreshBlockers(draft, now);
}

/** What SessionInteractions exposes for Bot to read and settle its children's requests. */
export interface BotInteractionPort {
  pendingApprovals(appSessionId: string): ProviderApprovalRequest[];
  respondToApproval(appSessionId: string, requestId: string, outcome: string): Promise<boolean>;
  isQuestionPending(appSessionId: string, requestId: string): boolean;
  answerQuestion(
    appSessionId: string,
    requestId: string,
    answers: { index: number; question: string; answer: string }[],
  ): boolean;
}

function nativeDecisionId(chat: string, runId: number, requestId: string): string {
  const digest = createHash('sha256').update(JSON.stringify([chat, runId, requestId]));
  return `d_${digest.digest('hex').slice(0, 32)}`;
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
  ) {}

  /** A child's native permission request that no rule or grant let through. */
  async approvalRequested(chat: string, requestId: string): Promise<void> {
    const approval = this.interactions
      .pendingApprovals(chat)
      .find(({ request }) => request.requestId === requestId);
    if (!approval) return;
    const child = this.service.peek((bot) => activeChild(bot, chat));
    if (!child) {
      await this.interactions.respondToApproval(chat, requestId, 'cancel');
      return;
    }
    const command = singleShellCommand(approval, {
      worktree: child.workspace.cwd,
      provider: child.settings.login.provider,
    });
    const { title, detail } = approval.request;
    await this.service.openDecision(
      {
        id: nativeDecisionId(chat, this.runId, requestId),
        commitmentId: child.commitmentId,
        bindingEpoch: child.epoch,
        subject: {
          kind: 'native-permission',
          chat,
          requestId,
          runtime: this.runId,
          target: command ?? (detail.trim() ? `${title}: ${detail.trim()}` : title),
        },
        ...(command && { command }),
      },
      () => {
        if (this.service.peek((bot) => activeChild(bot, chat))?.epoch !== child.epoch)
          throw new Error('This Bot child was stopped before its request was recorded.');
      },
    );
  }

  /** A request stopped waiting: answered, cancelled with its turn, or its chat closed. */
  async requestClosed(chat: string, requestId: string): Promise<void> {
    this.questions.delete(requestId);
    const decisionId = nativeDecisionId(chat, this.runId, requestId);
    if (this.service.peek(({ decisions }) => decisions.some(({ id }) => id === decisionId)))
      await this.service.requestGone(decisionId);
  }

  /** Remembers a child's native question until Bot answers it with chat_message. */
  questionAsked(question: SessionQuestion): string | undefined {
    const child = this.service.peek((bot) => activeChild(bot, question.appSessionId));
    if (!child) return undefined;
    this.questions.set(question.requestId, question);
    return child.commitmentId;
  }

  /**
   * Bot's answer to its child's open question: `answered`, or `not-pending`
   * when nothing waits on it any more. A permission request is never a
   * question, so naming one is refused and it keeps waiting for the user.
   */
  answerQuestion(chat: string, questionId: string, text: string): 'answered' | 'not-pending' {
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
    const question = this.questions.get(questionId);
    if (question?.appSessionId !== chat || !this.interactions.isQuestionPending(chat, questionId))
      return 'not-pending';
    const answers = question.questions.map(({ index, question: asked }) => ({
      index,
      question: asked,
      answer: text,
    }));
    if (!this.interactions.answerQuestion(chat, questionId, answers)) return 'not-pending';
    this.questions.delete(questionId);
    return 'answered';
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
    const callback = await this.answerInPlace(decision);
    return this.service.finishDecisionSettlement(decisionId, decision.revision, eventId, callback);
  }

  private async answerInPlace(decision: BotDecision): Promise<'settled' | 'gone'> {
    const { subject } = decision;
    if (
      subject.kind !== 'native-permission' ||
      decision.callbackGone ||
      subject.runtime !== this.runId
    )
      return 'gone';
    const approve = decision.settlement?.choice.kind === 'approve';
    const bound = this.service.peek(
      (bot) => activeChild(bot, subject.chat)?.epoch === decision.bindingEpoch,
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
      console.error(`Bot could not answer ${subject.chat}'s request ${subject.requestId}`, error);
      return 'gone';
    }
  }

  /** SessionInteractions asks before a writer child's step waits on the user: a grant may let it run once. */
  consumeGrant(chat: string, approval: ProviderApprovalRequest): Promise<boolean> | undefined {
    const child = this.service.peek((bot) => activeChild(bot, chat));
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
