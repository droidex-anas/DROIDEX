import type { NeedsYouAnswer, NeedsYouAsk, NeedsYouItem, QuestionAnswer } from '@droidex/protocol';
import { z } from 'zod';
import type { AutomationDeliveryReceipt } from '../automations/types.js';
import { errMsg } from '../errors.js';
import { isHidden } from './chatOrganization.js';
import type { SidebarHost } from './SidebarSessions.js';
import { NeedsYouStore, type StoredNeedsYou } from './needsYouStore.js';

const requestId = z.string().min(1).max(128);
const itemId = z.number().int().positive();
export const needsYouSettleSchema = z.union([
  z
    .object({
      type: z.literal('needsYou.settle'),
      requestId,
      itemId,
      decision: z.enum(['approve', 'deny']),
    })
    .strict(),
  z
    .object({
      type: z.literal('needsYou.settle'),
      requestId,
      itemId,
      answers: z
        .array(
          z
            .object({
              index: z.number().int().nonnegative(),
              question: z.string(),
              selected: z.array(z.string()),
              custom: z.string().optional(),
            })
            .strict(),
        )
        .min(1),
    })
    .strict(),
  z
    .object({ type: z.literal('needsYou.settle'), requestId, itemId, dismissed: z.literal(true) })
    .strict(),
]);

type Host = Pick<
  SidebarHost,
  | 'summary'
  | 'isOwnedSession'
  | 'organization'
  | 'deliver'
  | 'respondToApproval'
  | 'respondToQuestion'
  | 'needsYouChanged'
>;

/**
 * The approvals and questions that chats started by other chats wait on the
 * user for, listed in each starter's Needs You. Only the user settles them,
 * and the answer goes straight to the asking chat.
 */
export class NeedsYou {
  /** Rows this run raised, by the request each one mirrors. */
  private readonly live = new Map<string, number>();
  /** Chats with rows from an earlier run, whose requests ended with it. */
  private earlier = new Set<string>();
  /** Rows already settled whose delete failed: hidden, and deleted again on next use. */
  private readonly retiring = new Set<number>();
  /** Rows taken out of the store while their answer is on its way. A live one is left to that answer when its request settles. */
  private readonly answering = new Map<number, StoredNeedsYou>();
  /** Rows from an earlier run whose answer was refused and SQLite would not take back yet. */
  private readonly restoring = new Map<number, StoredNeedsYou>();
  /** Answers on their way to a chat; close waits for them to finish with the store. */
  private readonly deliveries = new Set<Promise<void>>();
  private db: NeedsYouStore | undefined;
  private problem: string | undefined;
  private closed = false;

  constructor(
    private readonly host: Host,
    private readonly path: string,
  ) {}

  /**
   * The chat whose Needs You lists what this chat asks: the chat that started it.
   * Past a teammate it is the chat that started the teammate, where the user is.
   */
  parentOf(appSessionId: string): string | undefined {
    const startedBy = this.host.summary(appSessionId)?.startedBy;
    if (startedBy?.by !== 'chat' || this.host.isOwnedSession(appSessionId)) return undefined;
    const starter = startedBy.appSessionId;
    const past = this.host.summary(starter)?.teammate ? this.parentOf(starter) : undefined;
    return past ?? starter;
  }

  asked(source: string, requestId: string, ask: NeedsYouAsk): void {
    const parent = this.parentOf(source);
    // A question with nothing to answer is left to the chat itself, and an
    // archived chat on either side lists nothing.
    if (
      !parent ||
      (ask.kind === 'question' && ask.questions.length === 0) ||
      this.archived(parent, source)
    )
      return;
    // A chat asking anew has moved on from what it asked before a restart,
    // even when the new ask cannot be kept.
    const dropped = this.withStore(false, (store) => this.dropEarlier(store, source));
    const id = this.withStore(undefined, (store) =>
      store.put({ parent, source, requestId, ask, createdAt: Date.now() }),
    );
    if (id !== undefined) this.live.set(liveKey(source, requestId), id);
    if (dropped || id !== undefined) this.publish();
  }

  /** The user answers in the asking chat. Recorded before the answer goes, as from the list, or refused. */
  answeredInChat(source: string, requestId: string): void {
    const key = liveKey(source, requestId);
    const id = this.live.get(key);
    if (id === undefined || this.answering.has(id)) return;
    const store = this.withStore(undefined, (db) => db);
    this.record(store, id);
    this.live.delete(key);
    this.publish();
  }

  /** The request stopped waiting: answered anywhere, cancelled, or its chat closed. */
  settled(source: string, requestId: string): void {
    const key = liveKey(source, requestId);
    const id = this.live.get(key);
    if (id === undefined || this.answering.has(id)) return;
    this.live.delete(key);
    this.withStore(undefined, (store) => {
      this.retire(store, id);
    });
    this.publish();
  }

  /* The user wrote in this chat, so what it asked before a restart is moot.
     Turns nobody typed, such as a restart's own continuation or the answer
     from Needs You, leave it listed. */
  userMessage(source: string): void {
    if (this.withStore(false, (store) => this.dropEarlier(store, source))) this.publish();
  }

  /** An archived or deleted chat asks nothing more, and its starter's list is gone. */
  organizationChanged(): void {
    const dropped = this.withStore(false, (store) => {
      const gone = this.shown(store).filter((row) => this.archived(row.parent, row.source));
      for (const row of gone) this.remove(store, row);
      return gone.length > 0;
    });
    if (dropped) this.publish();
  }

  /** Whether this chat asks or lists anything; assumed so while the store cannot be read. */
  involves(appSessionId: string): boolean {
    const rows = this.withStore(undefined, (store) => this.shown(store));
    return !rows || rows.some((row) => row.source === appSessionId || row.parent === appSessionId);
  }

  /** Whether the user, not another chat, has to answer this chat: listed here, or assumed for a child chat while the store cannot be read. */
  waitsOnUser(appSessionId: string): 'listed' | 'assumed' | false {
    const rows = this.withStore(undefined, (store) => this.shown(store));
    if (!rows) return this.parentOf(appSessionId) === undefined ? false : 'assumed';
    return rows.some((row) => row.source === appSessionId) ? 'listed' : false;
  }

  items(): NeedsYouItem[] {
    const rows = this.withStore([], (store) => this.shown(store));
    const live = new Set(this.live.values());
    return rows.map((row) => ({
      id: row.id,
      parentAppSessionId: row.parent,
      sourceAppSessionId: row.source,
      createdAt: row.createdAt,
      live: live.has(row.id),
      ask: row.ask,
    }));
  }

  /** The user's answer, from the starter's Needs You. */
  async settle(id: number, answer: NeedsYouAnswer): Promise<void> {
    const found = this.withStore(undefined, (store) => {
      const row =
        store.all().find((entry) => entry.id === id && !this.retiring.has(id)) ??
        this.restoring.get(id);
      return row && { store, row };
    });
    if (!found || this.owned(found.row)) throw new Error('That item was already answered.');
    const { store, row } = found;
    if ((row.ask.kind === 'approval') !== 'decision' in answer)
      throw new Error(
        row.ask.kind === 'approval' ? 'Approve or deny this request.' : 'Answer this question.',
      );
    if (row.ask.kind === 'question' && row.ask.questions.length === 0)
      throw new Error('Open the chat to answer it there.');
    const key = liveKey(row.source, row.requestId);
    const live = this.live.get(key) === row.id;
    if (live && 'dismissed' in answer) throw new Error('The chat still waits on this; answer it.');
    // The answer is recorded before it goes, so a later run never offers it again.
    if (!this.restoring.delete(row.id)) this.record(store, row.id);
    if (live) {
      await this.answerLive(row, answer);
      return;
    }
    // The chat stopped waiting on this with the restart, so turning it down
    // sends nothing, and a chat that is gone or cannot open never pins it.
    if ('dismissed' in answer || ('decision' in answer && answer.decision === 'deny')) {
      this.publish();
      return;
    }
    const delivery = this.deliverEarlier(store, row, 'answers' in answer ? answer.answers : []);
    this.deliveries.add(delivery);
    try {
      await delivery;
    } finally {
      this.deliveries.delete(delivery);
    }
  }

  /** Stops listing; resolves once answers in flight have retired what they sent. */
  async close(): Promise<void> {
    // Requests the shutdown settles stay stored, for the next run to show.
    this.closed = true;
    this.live.clear();
    await Promise.allSettled(this.deliveries);
    if (this.db) this.retryPending(this.db);
    this.db?.close();
    this.db = undefined;
  }

  /* The asking turn still waits, so the answer settles its request as a click
     in its chat does. The item stays listed until the chat takes the answer,
     and a refusal leaves it on screen with the reason for the next list to drop. */
  private async answerLive(row: StoredNeedsYou, answer: NeedsYouAnswer): Promise<void> {
    this.answering.set(row.id, row);
    try {
      if ('decision' in answer) {
        // Not taken when it stopped waiting first, or a plan could not leave Spec and was declined.
        if (!(await this.host.respondToApproval(row.source, row.requestId, answer.decision)))
          throw new Error('The chat did not take your answer. Open it to see why.');
      } else if ('answers' in answer)
        this.host.respondToQuestion(row.source, row.requestId, answer.answers);
    } finally {
      this.answering.delete(row.id);
      const key = liveKey(row.source, row.requestId);
      if (this.live.get(key) === row.id) this.live.delete(key);
    }
    this.publish();
  }

  /* The asking turn ended with the run that raised this, so the answer
     reaches the chat as the user's own message. The row, already out of the
     store, is listed until the answer lands and put back if it does not. */
  private async deliverEarlier(
    store: NeedsYouStore,
    row: StoredNeedsYou,
    answers: QuestionAnswer[],
  ): Promise<void> {
    this.answering.set(row.id, row);
    let receipt: AutomationDeliveryReceipt;
    try {
      receipt = await this.host.deliver(
        row.source,
        earlierAnswer(row.ask, answers),
        () => !this.closed && this.answering.has(row.id) && !this.owned(row),
      );
    } catch (error) {
      this.putBack(store, row);
      throw error;
    }
    // Withdrawn because the user moved on, or the chat was archived.
    const withdrawn = !this.answering.delete(row.id);
    if (receipt.status === 'accepted' || receipt.status === 'unknown') this.publish();
    else if (withdrawn) throw new Error('That item was already answered.');
    else {
      this.putBack(store, row);
      throw new Error(deliveryRefusal(receipt));
    }
  }

  private putBack(store: NeedsYouStore, row: StoredNeedsYou): void {
    this.answering.delete(row.id);
    this.restoring.set(row.id, row);
    this.restore(store, row);
    this.publish();
  }

  /** Puts a refused answer's row back; until SQLite takes it, the row stays listed and is tried again on next use. */
  private restore(store: NeedsYouStore, row: StoredNeedsYou): void {
    try {
      store.put(row);
      this.restoring.delete(row.id);
    } catch (error) {
      this.warn(`could not put back an unanswered item: ${errMsg(error)}`);
    }
  }

  private record(store: NeedsYouStore | undefined, id: number): void {
    try {
      if (!store) throw new Error('its store is unavailable');
      store.remove(id);
    } catch (error) {
      throw new Error(`Needs You could not record your answer: ${errMsg(error)}`);
    }
  }

  /* Needs You rides on requests, turns and organization changes that are not
     its own, so a SQLite failure is logged here and never fails those. */
  private withStore<T>(fallback: T, use: (store: NeedsYouStore) => T): T {
    if (this.closed) return fallback;
    try {
      if (!this.db) {
        const db = new NeedsYouStore(this.path);
        try {
          // Until this run raises its own, every row is from an earlier one.
          this.earlier = new Set(db.all().map((row) => row.source));
        } catch (error) {
          db.close();
          throw error;
        }
        this.db = db;
      }
      this.retryPending(this.db);
      return use(this.db);
    } catch (error) {
      this.warn(`is unavailable: ${errMsg(error)}`);
      return fallback;
    }
  }

  private dropEarlier(store: NeedsYouStore, source: string): boolean {
    if (!this.earlier.delete(source)) return false;
    const live = new Set(this.live.values());
    for (const row of this.shown(store))
      if (row.source === source && !live.has(row.id)) this.remove(store, row);
    return true;
  }

  private remove(store: NeedsYouStore, row: StoredNeedsYou): void {
    const key = liveKey(row.source, row.requestId);
    if (this.live.get(key) === row.id) this.live.delete(key);
    // An answer on its way is withdrawn; its row is already out of the store.
    if (!this.answering.delete(row.id) && !this.restoring.delete(row.id))
      this.retire(store, row.id);
  }

  /** Deletes a settled row; if SQLite refuses, the row stays hidden until a later delete lands. */
  private retire(store: NeedsYouStore, id: number): void {
    this.retiring.add(id);
    try {
      store.remove(id);
      this.retiring.delete(id);
    } catch (error) {
      this.warn(`could not clear an item: ${errMsg(error)}`);
    }
  }

  private retryPending(store: NeedsYouStore): void {
    for (const id of this.retiring) this.retire(store, id);
    for (const row of this.restoring.values()) this.restore(store, row);
  }

  /** What the list shows: stored rows not yet retired, answers on their way, and refused ones not yet put back. */
  private shown(store: NeedsYouStore): StoredNeedsYou[] {
    return [
      ...store.all().filter((row) => !this.retiring.has(row.id)),
      ...this.answering.values(),
      ...this.restoring.values(),
    ]
      .filter((row) => !this.owned(row))
      .sort((a, b) => a.id - b.id);
  }

  /** A row an earlier run kept for a chat a Project or the Bot now owns: neither listed nor answered. */
  private owned(row: StoredNeedsYou): boolean {
    return this.host.isOwnedSession(row.parent) || this.host.isOwnedSession(row.source);
  }

  private warn(problem: string): void {
    if (problem !== this.problem) console.warn(`Needs You ${problem}`);
    this.problem = problem;
  }

  private archived(parent: string, source: string): boolean {
    return isHidden(this.host.organization(parent)) || isHidden(this.host.organization(source));
  }

  private publish(): void {
    if (!this.closed) this.host.needsYouChanged(this.items());
  }
}

function liveKey(source: string, requestId: string): string {
  return `${source}\n${requestId}`;
}

/** The user's approval of an earlier ask, or their answers to its questions. */
function earlierAnswer(ask: NeedsYouAsk, answers: QuestionAnswer[]): string {
  const head = 'You asked this before DROIDEX restarted:';
  if (ask.kind === 'approval')
    return [
      head,
      ask.title,
      ...(ask.detail ? [ask.detail] : []),
      // The change itself tells apart two edits with the same title.
      ...(ask.diff ? ['', '```diff', ask.diff, '```'] : []),
      '',
      'I approve. Go ahead.',
    ].join('\n');
  return [
    head,
    ...ask.questions.flatMap(({ index, question }) => {
      const given = answers.find((entry) => entry.index === index);
      const words = [...(given?.selected ?? []), ...(given?.custom ? [given.custom] : [])];
      return [question, `My answer: ${words.join(', ') || '(none)'}`];
    }),
  ].join('\n');
}

function deliveryRefusal(
  receipt: Exclude<AutomationDeliveryReceipt, { status: 'accepted' | 'unknown' }>,
): string {
  switch (receipt.status) {
    case 'cancelled':
      return 'That item was already answered.';
    case 'unavailable':
      return `The chat could not be reached: ${receipt.error}`;
    case 'busy':
      return receipt.retryOn === 'capacity'
        ? 'DROIDEX already has as many chats open as it opens on its own. Open the chat to answer there.'
        : 'The chat is busy; try again in a moment.';
  }
}
