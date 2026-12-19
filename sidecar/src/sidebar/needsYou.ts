import type { NeedsYouAnswer, NeedsYouAsk, NeedsYouItem } from '@droidex/protocol';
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
]);

type Host = Pick<
  SidebarHost,
  | 'summary'
  | 'isProjectSession'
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
  /** Answers on their way to a chat; close waits for them to retire their rows. */
  private readonly deliveries = new Set<Promise<void>>();
  private db: NeedsYouStore | undefined;
  private problem: string | undefined;
  private closed = false;

  constructor(
    private readonly host: Host,
    private readonly path: string,
  ) {}

  /** The chat whose Needs You lists what this chat asks: the chat that started it. */
  parentOf(appSessionId: string): string | undefined {
    const startedBy = this.host.summary(appSessionId)?.startedBy;
    return startedBy?.by === 'chat' && !this.host.isProjectSession(appSessionId)
      ? startedBy.appSessionId
      : undefined;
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
    const id = this.withStore(undefined, (store) => {
      // A chat asking anew has moved on from what it asked before a restart.
      this.dropEarlier(store, source);
      return store.put({ parent, source, requestId, ask, createdAt: Date.now() });
    });
    if (id === undefined) return;
    this.live.set(liveKey(source, requestId), id);
    this.publish();
  }

  /** The request stopped waiting: answered anywhere, cancelled, or its chat closed. */
  settled(source: string, requestId: string): void {
    const key = liveKey(source, requestId);
    const id = this.live.get(key);
    if (id === undefined) return;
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
      const gone = store.all().filter((row) => this.archived(row.parent, row.source));
      for (const row of gone) this.remove(store, row);
      return gone.length > 0;
    });
    if (dropped) this.publish();
  }

  items(): NeedsYouItem[] {
    const rows = this.withStore([], (store) => store.all());
    const live = new Set(this.live.values());
    return rows
      .filter((row) => !this.retiring.has(row.id))
      .map((row) => ({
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
      const row = store.all().find((entry) => entry.id === id && !this.retiring.has(id));
      return row && { store, row };
    });
    if (!found) throw new Error('That item was already answered.');
    const { store, row } = found;
    if ((row.ask.kind === 'approval') !== 'decision' in answer)
      throw new Error(
        row.ask.kind === 'approval' ? 'Approve or deny this request.' : 'Answer this question.',
      );
    // Settling the request is what retires its row.
    if (this.live.get(liveKey(row.source, row.requestId)) === row.id) {
      if ('decision' in answer)
        await this.host.respondToApproval(
          row.source,
          row.requestId,
          answer.decision === 'approve' ? 'proceed_once' : 'refuse',
        );
      else this.host.respondToQuestion(row.source, row.requestId, answer.answers);
      return;
    }
    const delivery = this.deliverEarlier(store, row, answer);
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
    if (this.db) this.retryRetiring(this.db);
    this.db?.close();
    this.db = undefined;
  }

  // The asking turn ended with the run that raised this, so the answer
  // reaches the chat as the user's own message.
  private async deliverEarlier(
    store: NeedsYouStore,
    row: StoredNeedsYou,
    answer: NeedsYouAnswer,
  ): Promise<void> {
    const receipt = await this.host.deliver(
      row.source,
      earlierAnswer(row.ask, answer),
      () => !this.closed && !this.retiring.has(row.id) && store.has(row.id),
    );
    if (receipt.status !== 'accepted' && receipt.status !== 'unknown')
      throw new Error(deliveryRefusal(receipt));
    // It may have reached the chat, so it is never offered again: a refused
    // delete leaves the row hidden for the next use, or close, to retry.
    try {
      this.remove(store, row);
    } catch (error) {
      console.warn(`Needs You could not clear an answered item: ${errMsg(error)}`);
    }
    this.publish();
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
      this.retryRetiring(this.db);
      return use(this.db);
    } catch (error) {
      const problem = errMsg(error);
      if (problem !== this.problem) console.warn(`Needs You is unavailable: ${problem}`);
      this.problem = problem;
      return fallback;
    }
  }

  private dropEarlier(store: NeedsYouStore, source: string): boolean {
    if (!this.earlier.delete(source)) return false;
    const live = new Set(this.live.values());
    for (const row of store.all())
      if (row.source === source && !live.has(row.id)) this.retire(store, row.id);
    return true;
  }

  private remove(store: NeedsYouStore, row: StoredNeedsYou): void {
    const key = liveKey(row.source, row.requestId);
    if (this.live.get(key) === row.id) this.live.delete(key);
    this.retire(store, row.id);
  }

  /** Deletes a settled row; if SQLite refuses, the row stays hidden until a later delete lands. */
  private retire(store: NeedsYouStore, id: number): void {
    this.retiring.add(id);
    store.remove(id);
    this.retiring.delete(id);
  }

  private retryRetiring(store: NeedsYouStore): void {
    try {
      for (const id of this.retiring) this.retire(store, id);
    } catch {
      // Still refused; the rows stay hidden and the next use tries again.
    }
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

function earlierAnswer(ask: NeedsYouAsk, answer: NeedsYouAnswer): string {
  const head = 'You asked this before DROIDEX restarted:';
  if (ask.kind === 'approval') {
    const approved = 'decision' in answer && answer.decision === 'approve';
    return [
      head,
      ask.title,
      ...(ask.detail ? [ask.detail] : []),
      '',
      approved ? 'I approve. Go ahead.' : 'I deny it. Do not do it.',
    ].join('\n');
  }
  const answers = 'answers' in answer ? answer.answers : [];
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
