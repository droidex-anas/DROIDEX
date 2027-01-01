import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { childRole } from './botRoles.js';
import {
  activeChild,
  COALESCE_MS,
  isActiveChildIntent,
  ownerOf,
  type BotChildLaunch,
  type BotCommitment,
  type BotDecision,
  type BotInboxItem,
  type BotIntent,
  type BotOutput,
  type BotPrWatch,
  type BotRecord,
  helpersOf,
} from './botStore.js';
import { doneKey, isDone, newsBeingTold } from './childDeliveries.js';
import { expireDecision, expireGrants, refreshBlockers, voidApprovals } from './decisions.js';
import { holdHome } from './homeHolds.js';
import { removeReminders } from './reminders.js';
import { cancelWorkerAsks, isWorkerAnswer } from './workerAsks.js';
import { showEvent } from './timeline.js';

// The user's controls over a commitment, and what ends with it
// (docs/internal/bot-architecture.md 4.4 and 5.5). These are the store's rules,
// applied by BotService inside one commit.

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
 * Queues a background item, replacing an unclaimed one with the same key. It is for Home,
 * or for the agent that `about` helps.
 */
export function queueForHome(
  draft: BotRecord,
  item: BotInboxItem,
  coalesceUntil: number,
  about?: string,
): void {
  const claimed = newsBeingTold(draft);
  draft.inbox = draft.inbox.filter(
    ({ id, key }) => item.key === undefined || key !== item.key || claimed.has(id),
  );
  const owner = about === undefined ? undefined : ownerOf(draft, about);
  if (owner) {
    draft.inbox.push({ ...item, to: owner.appSessionId });
    return;
  }
  draft.inbox.push(item);
  holdHome(draft, 'updates', { until: coalesceUntil });
}

const KEPT_QUIET_NOTES = 12;

/** Queues a quiet note for Home's next turn, keeping only the newest quiet notes. */
export function queueQuietForHome(draft: BotRecord, key: string, text: string, at: number): void {
  queueForHome(
    draft,
    { id: `${key}:${String(at)}`, source: 'home', key, text, at, quiet: true },
    0,
  );
  const old = new Set(draft.inbox.filter((one) => one.quiet).slice(0, -KEPT_QUIET_NOTES));
  // A turn being handed over holds on to what it was given.
  draft.inbox = draft.inbox.filter(
    (one) => !old.has(one) || draft.delivery?.itemIds.includes(one.id),
  );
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

/** News of a helper that the agent it helps did not surely hear, so that Home hears it. */
export function giveToHome(draft: BotRecord, matches: (item: BotInboxItem) => boolean): void {
  const drop = new Set<string>();
  for (const item of draft.inbox) {
    if (item.to === undefined || !matches(item)) continue;
    if (isWorkerAnswer(item) && !activeChild(draft, item.to)) {
      drop.add(item.id);
      continue;
    }
    item.text = `Meant for child ${item.to}, which may not have heard it: ${item.text}`;
    delete item.to;
  }
  if (drop.size > 0) draft.inbox = draft.inbox.filter(({ id }) => !drop.has(id));
}

/** Tells Home, or the agent that `about` helps, what the user did with a control, the latest one per subject. */
export function tellHome(
  draft: BotRecord,
  subject: string,
  text: string,
  now: number,
  commitmentId?: string,
  about?: string,
): void {
  const item: BotInboxItem = {
    id: randomUUID(),
    at: now,
    source: 'home',
    key: controlKey(subject),
    text,
    ...(commitmentId && { commitmentId }),
  };
  queueForHome(draft, item, now + COALESCE_MS, about);
}

/** The answer that lets another child take the place of one the user stopped. Nothing else does. */
export const ALLOW_REPLACEMENT = 'Allow a replacement';

/** The answer that lets Bot work in the `folder` a question is about. Nothing else does. */
export const ALLOW_FOLDER = 'Let Bot work there';

/** The answer that also lets Bot work in every other folder from then on, but not one the user took from it. */
export const ALLOW_ANY_FOLDER = 'Let Bot work in any folder';

/**
 * The child the user stopped in the role `next` would fill, until they allow a replacement for it.
 * Helpers share a role, so for them it is the one with the same work.
 */
export function unreleasedUserStop(
  bot: Readonly<BotRecord>,
  next: Pick<BotChildLaunch, 'commitmentId' | 'workspaceGrant' | 'kind' | 'owner' | 'title'>,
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
      child.owner === next.owner &&
      (child.owner === undefined || child.title === next.title) &&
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

/** Bot comes back to nothing for it any more, nor follows or handles a chat of the user's for it. */
export function endCommitmentWatches(draft: BotRecord, commitmentId: string): void {
  removeReminders(draft, (watch) => watch.commitmentId === commitmentId);
  draft.chatWatches = draft.chatWatches.filter((watch) => watch.commitmentId !== commitmentId);
  for (const watch of draft.watches) {
    if (watch.kind === 'pr' && watch.commitmentId === commitmentId && watch.state === 'active')
      endPrWatch(watch, 'commitment-settled');
  }
}

/** Withdraws what still waits on the user, once nothing can act on the answer. */
function expireDecisions(draft: BotRecord, matches: (decision: BotDecision) => boolean): void {
  for (const decision of draft.decisions) {
    if (['open', 'deferred', 'stale'].includes(decision.state) && matches(decision))
      expireDecision(draft, decision);
  }
}

/**
 * Ends a child's binding: its approvals, grants and watch go with it, and it never acts again.
 * Its helpers end too, since nobody would hear them. Returns the chats still to be closed.
 */
export function stopChild(draft: BotRecord, intent: BotIntent, now: number): string[] {
  if (!intent.child || !isActiveChildIntent(intent)) return [];
  const { appSessionId: chat, commitmentId, title } = intent.child;
  if (intent.state === 'queued') intent.child.unstarted = true;
  // A done that waited for its pull request is out of date once a fix or a message asked for more.
  if (!isDone(draft.intents, chat)) {
    const claimed = newsBeingTold(draft);
    draft.inbox = draft.inbox.filter(({ id, key }) => key !== doneKey(chat) || claimed.has(id));
  }
  // The epoch moves first: every approval and grant of this binding ends with it.
  intent.state = 'cancelled';
  intent.child.epoch += 1;
  delete intent.child.pending;
  expireDecisions(draft, ({ subject }) => 'chat' in subject && subject.chat === chat);
  expireGrants(draft, now, chat);
  for (const watch of draft.watches) {
    if (watch.kind === 'pr' && watch.chat === chat && watch.state === 'active')
      endPrWatch(watch, 'child-stopped');
  }
  const event = { commitmentId, at: now, kind: 'status', chat, text: `Stopped ${title}.` } as const;
  showEvent(draft, event, 'An agent was stopped.');
  cancelWorkerAsks(draft, chat);
  giveToHome(draft, ({ to }) => to === chat);
  const helpers = helpersOf(draft, chat).flatMap((helper) => stopChild(draft, helper, now));
  refreshBlockers(draft, now);
  return [chat, ...helpers];
}

/** The agents of a commitment that nobody stopped, whether they work or not. */
export function childrenOf(bot: Readonly<BotRecord>, commitmentId: string) {
  return bot.intents.filter(
    (intent): intent is BotIntent & { child: BotChildLaunch } =>
      intent.child?.commitmentId === commitmentId && isActiveChildIntent(intent),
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
  // refreshBlockers restores a wait on a decision.
  item.status = item.criteriaFrozenAt === undefined ? 'ready' : 'running';
  item.preview = 'Resumed by you.';
  item.revision += 1;
  item.changedAt = now;
  refreshBlockers(draft, now);
  const text = 'The user resumed this commitment. Carry on with it.';
  tellHome(draft, item.commitmentId, text, now, item.commitmentId);
}

/** Closes the commitment and everything under it. Returns the chats still to be closed. `byHome` needs no telling. */
export function cancelCommitment(
  draft: BotRecord,
  item: BotCommitment,
  now: number,
  byHome: boolean,
): string[] {
  const { commitmentId } = item;
  // The children first, since each stop writes the row's preview too.
  const chats = childrenOf(draft, commitmentId).flatMap((intent) => stopChild(draft, intent, now));
  item.status = 'cancelled';
  item.preview = 'Cancelled by you.';
  item.revision += 1;
  item.changedAt = now;
  delete item.blocker;
  expireDecisions(draft, (decision) => decision.commitmentId === commitmentId);
  endCommitmentWatches(draft, commitmentId);
  const text =
    'The user cancelled this commitment and its children were stopped. Do not restart it.';
  if (!byHome) tellHome(draft, commitmentId, text, now, commitmentId);
  return chats;
}
