import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import {
  isActiveChildIntent,
  type BotChildLaunch,
  type BotCommitment,
  type BotDecision,
  type BotInboxItem,
  type BotIntent,
  type BotOutput,
  type BotPrWatch,
  type BotRecord,
} from './botStore.js';
import { childRole } from './childScope.js';
import { expireGrants, refreshBlockers, voidApprovals } from './decisions.js';
import { removeReminders } from './reminders.js';
import { addEvent } from './timeline.js';

// The user's controls over a commitment, and what ends with it
// (docs/internal/bot-architecture.md 4.4 and 5.5). These are the store's rules,
// applied by BotService inside one commit.

const NOTICE_WINDOW_MS = 500;

/** Records an output on its commitment, once per ref. */
export function recordOutput(draft: BotRecord, output: BotOutput): void {
  const item = draft.commitments.find(({ commitmentId }) => commitmentId === output.commitmentId);
  if (!item || item.outputs.some((ref) => isDeepStrictEqual(ref, output.ref))) return;
  item.outputs.push(output.ref);
  item.revision += 1;
  item.changedAt = output.createdAt;
  draft.outputs.push(output);
}

/**
 * Lists in Files each output a commitment links but the record does not index:
 * a record saved before `outputs` existed. Remove once no such store is left.
 */
export function indexOutputs(
  draft: BotRecord,
  describe: (ref: BotOutput['ref']) => Pick<BotOutput, 'title' | 'createdAt'> | undefined,
): void {
  for (const { commitmentId, title, changedAt, outputs } of draft.commitments) {
    for (const ref of outputs) {
      if (draft.outputs.some((output) => isDeepStrictEqual(output.ref, ref))) continue;
      const saved = draft.intents.find(({ result }) => isDeepStrictEqual(result, ref));
      const chat = /^child:([^:]+):/.exec(saved?.actionId ?? '')?.[1];
      draft.outputs.push({
        ref,
        commitmentId,
        ...(chat && { chat }),
        ...(describe(ref) ?? { title, createdAt: changedAt }),
      });
    }
  }
}

/** Queues a background item for Home, replacing an unclaimed one with the same key. */
export function queueForHome(draft: BotRecord, item: BotInboxItem, coalesceUntil: number): void {
  const claimed = new Set(draft.delivery?.itemIds);
  draft.inbox = draft.inbox.filter(
    ({ id, key }) => item.key === undefined || key !== item.key || claimed.has(id),
  );
  draft.inbox.push(item);
  draft.inboxAt = Math.max(draft.inboxAt ?? 0, coalesceUntil);
}

function controlKey(subject: string): string {
  return `control:${subject}`;
}

/** Whether this item tells Home about a control the user used. It goes with their next message. */
export function isControlNotice({ key }: Pick<BotInboxItem, 'key'>): boolean {
  return key?.startsWith(controlKey('')) ?? false;
}

/** Takes back what the user did before Home heard of it. */
export function withdrawNotice(draft: BotRecord, subject: string): void {
  draft.inbox = draft.inbox.filter(({ key }) => key !== controlKey(subject));
}

/** Tells Home what the user did with a control, the latest one per subject. */
export function tellHome(
  draft: BotRecord,
  subject: string,
  text: string,
  now: number,
  commitmentId?: string,
): void {
  const item: BotInboxItem = {
    id: randomUUID(),
    at: now,
    source: 'home',
    key: controlKey(subject),
    text,
    ...(commitmentId && { commitmentId }),
  };
  queueForHome(draft, item, now + NOTICE_WINDOW_MS);
}

/** The answer that lets another child take the place of one the user stopped. Nothing else does. */
export const ALLOW_REPLACEMENT = 'Allow a replacement';

/** The child the user stopped in the role `next` would fill, until they allow a replacement for it. */
export function unreleasedUserStop(
  bot: Readonly<BotRecord>,
  next: BotChildLaunch,
): BotChildLaunch | undefined {
  const allowed = new Set(
    bot.decisions.flatMap(({ replaces, state, settlement }) =>
      state === 'approved' &&
      settlement?.choice.kind === 'option' &&
      settlement.choice.option === ALLOW_REPLACEMENT
        ? [replaces]
        : [],
    ),
  );
  return bot.intents.find(
    ({ child }) =>
      child?.stoppedByUser &&
      child.commitmentId === next.commitmentId &&
      child.workspaceGrant === next.workspaceGrant &&
      childRole(child.kind) === childRole(next.kind) &&
      !allowed.has(child.appSessionId),
  )?.child;
}

export function endPrWatch(
  watch: BotPrWatch,
  reason: NonNullable<BotPrWatch['endedReason']>,
): void {
  watch.state = 'ended';
  watch.endedReason = reason;
  delete watch.fix;
}

export function endCommitmentWatches(draft: BotRecord, commitmentId: string): void {
  removeReminders(draft, (watch) => watch.commitmentId === commitmentId);
  for (const watch of draft.watches) {
    if (watch.kind === 'pr' && watch.commitmentId === commitmentId && watch.state === 'active')
      endPrWatch(watch, 'commitment-settled');
  }
}

/** Withdraws what still waits on the user, once nothing can act on the answer. */
function expireDecisions(draft: BotRecord, matches: (decision: BotDecision) => boolean): void {
  for (const decision of draft.decisions) {
    if (!['open', 'deferred', 'stale'].includes(decision.state) || !matches(decision)) continue;
    decision.state = 'expired';
    decision.revision += 1;
  }
}

/** Ends a child's binding: its approvals, grants and watch go with it, and it never acts again. */
export function stopChild(draft: BotRecord, intent: BotIntent, now: number): void {
  if (!intent.child || !isActiveChildIntent(intent)) return;
  const { appSessionId: chat, commitmentId, title } = intent.child;
  // The epoch moves first: every approval and grant of this binding ends with it.
  intent.state = 'cancelled';
  intent.child.epoch += 1;
  delete intent.child.pending;
  expireDecisions(draft, ({ subject }) => subject.kind !== 'user-choice' && subject.chat === chat);
  expireGrants(draft, now, chat);
  for (const watch of draft.watches) {
    if (watch.kind === 'pr' && watch.chat === chat && watch.state === 'active')
      endPrWatch(watch, 'child-stopped');
  }
  addEvent(draft, { commitmentId, at: now, kind: 'status', chat, text: `Stopped ${title}.` });
  refreshBlockers(draft, now);
}

function childrenOf(draft: BotRecord, commitmentId: string): BotIntent[] {
  return draft.intents.filter(
    (intent) => intent.child?.commitmentId === commitmentId && isActiveChildIntent(intent),
  );
}

/** A pause spends no approval: what the user allowed before it must be asked again after. */
export function pauseCommitment(draft: BotRecord, item: BotCommitment, now: number): void {
  item.status = 'paused';
  item.preview = 'Paused by you.';
  item.revision += 1;
  item.changedAt = now;
  voidApprovals(draft, now, item.commitmentId);
  const text =
    'The user paused this commitment. Start and send nothing for it until they resume it.';
  tellHome(draft, item.commitmentId, text, now, item.commitmentId);
}

export function resumeCommitment(draft: BotRecord, item: BotCommitment, now: number): void {
  // refreshBlockers restores a wait on a decision; any other blocker still needs the user.
  if (item.blocker && item.blocker.kind !== 'decision') item.status = 'needs-user';
  else item.status = item.criteriaFrozenAt === undefined ? 'ready' : 'running';
  item.preview = 'Resumed by you.';
  item.revision += 1;
  item.changedAt = now;
  refreshBlockers(draft, now);
  const text = 'The user resumed this commitment. Carry on with it.';
  tellHome(draft, item.commitmentId, text, now, item.commitmentId);
}

/** Closes the commitment and everything under it. Returns the chats still to be closed. */
export function cancelCommitment(draft: BotRecord, item: BotCommitment, now: number): string[] {
  const { commitmentId } = item;
  item.status = 'cancelled';
  item.preview = 'Cancelled by you.';
  item.revision += 1;
  item.changedAt = now;
  delete item.blocker;
  const children = childrenOf(draft, commitmentId);
  for (const intent of children) stopChild(draft, intent, now);
  expireDecisions(draft, (decision) => decision.commitmentId === commitmentId);
  endCommitmentWatches(draft, commitmentId);
  const text =
    'The user cancelled this commitment and its children were stopped. Do not restart it.';
  tellHome(draft, commitmentId, text, now, commitmentId);
  return children.flatMap(({ child }) => (child ? [child.appSessionId] : []));
}
