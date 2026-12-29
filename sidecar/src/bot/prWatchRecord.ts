import { randomUUID } from 'node:crypto';
import {
  COALESCE_MS,
  activeChild,
  isOpenCommitment,
  ownerOf,
  type BotChildLaunch,
  type BotPrFix,
  type BotPrNotice,
  type BotPrWatch,
  type BotRecord,
} from './botStore.js';
import { pushBranch } from './childBase.js';
import { endPrWatch, queueForHome } from './commitments.js';
import { FIX_ACTION } from './childDeliveries.js';
import { newsBeingTold } from './homeNews.js';
import { showEvent } from './timeline.js';

// What a pull request watch records, as changes to a store draft. BotService
// commits them; WatchedPrs decides when.

/** Green, ready and ended take each other's place, so Home hears only the last. */
const STATUS = 'status';

/** `text` is Home's. `shown` is what the user reads instead, where Home's words would not do for them. */
interface PrWords {
  text: string;
  shown?: string;
}

export interface PrNotice extends PrWords {
  kind: BotPrNotice;
}

/** One check of a watched PR. */
export interface PrReading {
  head: string;
  checks: NonNullable<BotPrWatch['lastCheckStatus']>;
  /** How many of them finished, which moves while the status stays pending. */
  checksDone: number;
  /** Everything there is to tell about the PR now, by key. */
  news: readonly string[];
  /** Checks still run, or something is left for the writer. */
  moves: boolean;
  notice?: PrNotice;
}

export function activePrWatch(
  { watches }: Readonly<Pick<BotRecord, 'watches'>>,
  watchId: string,
): BotPrWatch | undefined {
  const watch = watches.find((item) => item.watchId === watchId);
  return watch?.kind === 'pr' && watch.state === 'active' ? watch : undefined;
}

/** The watch that finding a child's PR again leaves alone: it runs, or Home or its time ended it. */
export function standingPrWatch(
  { watches }: Readonly<Pick<BotRecord, 'watches'>>,
  { chat, pr }: Pick<BotPrWatch, 'chat' | 'pr'>,
): BotPrWatch | undefined {
  return watches.find(
    (item): item is BotPrWatch =>
      item.kind === 'pr' &&
      item.chat === chat &&
      item.pr === pr &&
      (item.state !== 'ended' || item.endedReason === 'expired'),
  );
}

/** The writer whose pull requests this commitment may have watched. */
export function requireWriter(
  bot: Readonly<BotRecord>,
  commitmentId: string,
  chat: string,
): BotChildLaunch {
  const commitment = bot.commitments.find((item) => item.commitmentId === commitmentId);
  if (!commitment || !isOpenCommitment(commitment))
    throw new Error(
      `Set a watch on an open commitment from item_list; ${commitmentId} is not one.`,
    );
  const child = activeChild(bot, chat);
  if (child?.commitmentId !== commitmentId)
    throw new Error(`Choose an active writer child belonging to ${commitmentId} from chat_list.`);
  if (child.kind !== 'implement')
    throw new Error('A read-only child cannot own a pull request watch. Name the writer child.');
  if (!bot.delegation.workspaces.includes(child.workspaceGrant))
    throw new Error('The user has not granted this repository in Bot delegation settings.');
  return child;
}

/** One watch per writer and one per PR. Watching the same PR again only moves its end. */
export function addPrWatch(draft: BotRecord, next: BotPrWatch): BotPrWatch {
  const child = requireWriter(draft, next.commitmentId, next.chat);
  if (child.epoch !== next.bindingEpoch || pushBranch(child) !== next.branch)
    throw new Error('The writer child changed while its pull request was read. Try again.');
  const watching = draft.watches.find(
    (item): item is BotPrWatch =>
      item.kind === 'pr' &&
      item.state === 'active' &&
      (item.chat === next.chat || item.pr === next.pr),
  );
  if (!watching) {
    draft.watches.push(next);
    return next;
  }
  if (watching.pr !== next.pr)
    throw new Error(
      `This child already has a live watch on ${watching.pr}. Cancel ${watching.watchId} first.`,
    );
  if (watching.chat !== next.chat)
    throw new Error(`${watching.chat} already fixes this pull request, and only one chat may.`);
  watching.until = next.until;
  watching.reason = next.reason;
  return watching;
}

/** Tells Home once per head. True when Home has something new to hear. */
export function noticePr(draft: BotRecord, watch: BotPrWatch, notice: PrNotice): boolean {
  if (watch.told.includes(notice.kind)) return false;
  watch.told.push(notice.kind);
  const isStatus = notice.kind === 'green' || notice.kind === 'ready';
  tell(draft, watch, isStatus ? STATUS : notice.kind, notice);
  return true;
}

export function prStatusKey(pr: string): string {
  return prKey(pr, STATUS);
}

export function prKey(pr: string, subject: string): string {
  return `pr:${pr}:${subject}`;
}

function tell(
  draft: BotRecord,
  watch: BotPrWatch,
  subject: string,
  { text, shown = text }: PrWords,
): void {
  const at = Date.now();
  const { commitmentId, chat, pr } = watch;
  const key = prKey(pr, subject);
  queueForHome(
    draft,
    { id: randomUUID(), source: 'pr', commitmentId, key, text, at },
    at + COALESCE_MS,
    chat,
  );
  show(draft, watch, { text, shown }, at);
}

function show(
  draft: BotRecord,
  { chat, commitmentId }: BotPrWatch,
  { text, shown = text }: PrWords,
  at: number,
): void {
  showEvent(draft, { commitmentId, at, chat, kind: 'pr', text: shown }, shown);
}

export function recordPrReading(
  draft: BotRecord,
  watch: BotPrWatch,
  { head, checks, checksDone, news, moves, notice }: PrReading,
): boolean {
  watch.told = watch.lastHead === head ? watch.told.filter((kind) => kind !== 'unreadable') : [];
  watch.lastHead = head;
  watch.lastCheckStatus = checks;
  watch.lastChecksDone = checksDone;
  watch.moves = moves;
  watch.handled = watch.handled.filter((key) => news.includes(key));
  // Nothing is left for the writer, so nothing waits for its account to have room.
  if (news.every((key) => watch.handled.includes(key))) {
    watch.told = watch.told.filter((kind) => kind !== 'held');
    withdraw(draft, watch, 'held');
  }
  if (checks === 'passed') watch.attempted = {};
  // What Home has not heard yet goes when it is no longer so.
  if (withdraw(draft, watch, STATUS, notice?.text)) forgetReady(watch);
  // Ready says that checks passed too, so Home hears one of them.
  const isTold = notice?.kind === 'green' && watch.told.includes('ready');
  return notice !== undefined && !isTold && noticePr(draft, watch, notice);
}

/** Has Home hear again that it is green or ready, once that is so. */
export function forgetReady(watch: BotPrWatch): void {
  watch.told = watch.told.filter((kind) => kind !== 'green' && kind !== 'ready');
}

/** Takes back what Home has not heard on `subject`, unless it still says `text`. */
function withdraw(draft: BotRecord, { pr }: BotPrWatch, subject: string, text?: string): boolean {
  const key = prKey(pr, subject);
  const claimed = newsBeingTold(draft);
  const kept = draft.inbox.filter(
    (item) => item.key !== key || item.text === text || claimed.has(item.id),
  );
  const isWithdrawn = kept.length < draft.inbox.length;
  draft.inbox = kept;
  return isWithdrawn;
}

export function fixActionId({ deliveryId }: Pick<BotPrFix, 'deliveryId'>): string {
  return `${FIX_ACTION}:${deliveryId}`;
}

/** Records a fix before the writer gets it. Like a message from Bot, it is owed a report. */
export function reservePrFix(draft: BotRecord, watch: BotPrWatch, fix: BotPrFix): void {
  const { chat, commitmentId } = watch;
  const { deliveryId } = fix;
  watch.fix = fix;
  draft.intents.push({
    actionId: fixActionId(fix),
    fingerprint: deliveryId,
    state: 'queued',
    destination: { chat, commitmentId, deliveryId },
  });
}

/**
 * What became of a hand-over. A fix that did not arrive leaves nothing. One the
 * writer has is never sent again, and a check it was already asked to fix at an
 * earlier head is a plateau, which Home hears.
 */
export function settlePrFix(
  draft: BotRecord,
  watch: BotPrWatch,
  fix: BotPrFix,
  state: 'delivered' | 'not-delivered' | 'unknown',
): boolean {
  const intent = draft.intents.find(({ actionId }) => actionId === fixActionId(fix));
  if (intent?.state !== 'queued') return false;
  if (state === 'not-delivered') {
    draft.intents = draft.intents.filter((item) => item !== intent);
    return false;
  }
  intent.state = state;
  const again = fix.checks.filter((check) => (watch.attempted[check] ?? fix.head) !== fix.head);
  for (const check of fix.checks) watch.attempted[check] = fix.head;
  watch.handled = [...new Set([...watch.handled, ...fix.keys])];
  // What it changes can make the rest news again. Green stands until a check fails.
  const isGreen = watch.told.some((kind) => kind === 'green' || kind === 'ready');
  watch.told = isGreen && fix.checks.length === 0 ? ['green'] : [];
  return (
    again.length > 0 &&
    noticePr(draft, watch, {
      kind: 'plateau',
      text: `PR #${String(watch.prNumber)}: ${again.join(', ')} failed again after the last fix. ${watch.chat} has the new failure. If it repeats, a stronger model or a second opinion may help.`,
      shown: `PR #${String(watch.prNumber)}: ${again.join(', ')} failed again after the last fix.`,
    })
  );
}

/** Ends a watch for a reason that Home, or the agent its writer helps, has to hear. */
export function closePrWatch(
  draft: BotRecord,
  watch: BotPrWatch,
  reason: NonNullable<BotPrWatch['endedReason']>,
  words: PrWords,
): void {
  endPrWatch(watch, reason);
  // The agent it helps merged it itself, so that only shows on the job.
  if (reason === 'merged' && ownerOf(draft, watch.chat)) {
    withdraw(draft, watch, STATUS);
    show(draft, watch, words, Date.now());
  } else tell(draft, watch, STATUS, words);
}
