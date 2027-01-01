import { randomUUID } from 'node:crypto';
import {
  BOT_ASKER,
  ownTeammateId,
  REPORT_WAKE_LIMIT,
  teammateOf,
  type SessionSummary,
  type SessionTeammate,
  type Teammate,
} from '@droidex/protocol';
import { errMsg } from '../errors.js';
import type { TurnReport } from '../PrimaryTurnState.js';
import { isHidden } from '../sidebar/chatOrganization.js';
import { clipReply, SETTLE_MS, type ReportBack } from '../sidebar/reportBack.js';
import type { StoredReport } from '../sidebar/reportBackStore.js';
import type { SidebarHost } from '../sidebar/SidebarSessions.js';

const MAX_TEAMMATE_HANDOFFS = 3;
/** Opens the id of what a teammate tells Bot without being asked. */
export const UNASKED = 'unasked:';

/** Next teammate-to-teammate handoff count when `from` hands work to a teammate, or throws past the limit. */
export function nextTeammateHandoff(
  from: Pick<SessionSummary, 'teammate' | 'startedBy'>,
  current: number,
): number {
  if (!teammateOf(from)) return 0;
  const next = current + 1;
  if (next > MAX_TEAMMATE_HANDOFFS)
    throw new Error(
      'Too many teammate handoffs in a row: finish it yourself or say in your answer who should go on.',
    );
  return next;
}

/** How a message reached its teammate. One that waits goes in as soon as the teammate is free for it. */
export type AskDelivery = 'started' | 'waiting';

export interface SentAsk {
  /** The teammate's own conversation. */
  chat: string;
  delivery: AskDelivery;
}

/** What came of an ask of Bot's. */
export interface TeammateAnswer {
  /** The id it was asked under. */
  id: string;
  teammate: Omit<SessionTeammate, 'own'>;
  /** The teammate's own conversation. */
  chat: string;
  /** What it said, or with `failed` why it could not. */
  text: string;
  failed?: true;
}

export interface TeammateAsk {
  teammate: Pick<Teammate, 'id' | 'name'>;
  /** The whole prompt its conversation is given, as botMessage.ts writes it. */
  prompt: string;
  /** The chat its answer goes back to, or BOT_ASKER. */
  asker: string;
  /** Names the ask in Bot's answer. A new one when left out. */
  id?: string;
  /** Teammate-to-teammate handoffs in a row that led to this ask. */
  handoffs?: number;
  /** False when the answer shows to the user without waking the asking chat. */
  reportBack?: boolean;
}

interface Ask extends TeammateAsk {
  id: string;
  handoffs: number;
  /** The conversation that is to answer it, once there is one. */
  chat?: string;
  /** What that conversation is given: the prompt, after what an earlier one said when this one opens for it. */
  text: string;
  /** Undefined while waiting in line; `going-in` until a turn takes it; that turn; or `cut-off` awaiting the next turn to end. */
  turn?: TurnReport | 'going-in' | 'cut-off';
  /** Chats the teammate set to work for it. They report to the teammate, which then says more. */
  helpers: Set<string>;
  /** Ask ids this turn sent to other teammates, each matched on delivery without colliding by chat id. */
  waitingOn: Set<string>;
  /** What its turn said, while `helpers` still work. */
  said?: string;
  /** Set until the one who asked was told how it went out. */
  sent?: { resolve: (sent: SentAsk) => void; reject: (error: Error) => void };
}

type AsksHost = Pick<
  SidebarHost,
  | 'conversations'
  | 'deliver'
  | 'isBlocked'
  | 'organization'
  | 'starts'
  | 'summary'
  | 'whenChatsKnown'
>;

/**
 * Takes a message to a teammate's one conversation and its answer back to
 * whoever asked, once. A busy teammate finishes its turn first, then takes
 * each waiting ask in order in a turn of its own. When that turn set other
 * chats to work, the answer is the reply of the last turn they wake. An ask
 * that cannot be answered ends with the reason, so nobody waits for ever:
 * ReportBack holds a row for each from the start, which the next run delivers
 * when DROIDEX closed over it.
 */
export class TeammateAsks {
  /** In the order they were asked. */
  private readonly asks = new Map<string, Ask>();
  /** The teammates whose waiting asks are being handed over now. */
  private readonly handing = new Set<string>();
  private timer?: ReturnType<typeof setTimeout>;
  private closed = false;
  private tellBot?: (answer: TeammateAnswer) => Promise<void> | void;
  private telling = Promise.resolve();

  constructor(
    private readonly host: AsksHost,
    private readonly reports: ReportBack,
  ) {
    reports.onDelivered = (chat, delivered, turn) => {
      this.goOn(chat, delivered, turn);
    };
    reports.madeFor = (chat, { source, ask: askId }) =>
      this.of(chat).find(({ helpers, waitingOn }) =>
        askId ? waitingOn.has(askId) : helpers.has(source),
      )?.id;
  }

  /** Resolves once the message is on its way, never waiting for the answer. Throws when it could not be sent. */
  ask(asked: TeammateAsk): Promise<SentAsk> {
    const ask: Ask = {
      ...asked,
      id: asked.id ?? randomUUID(),
      handoffs: asked.handoffs ?? 0,
      text: asked.prompt,
      helpers: new Set(),
      waitingOn: new Set(),
    };
    return new Promise((resolve, reject) => {
      if (this.closed) {
        reject(new Error('DROIDEX is closing.'));
        return;
      }
      ask.sent = { resolve, reject };
      this.asks.set(ask.id, ask);
      if (ask.asker !== BOT_ASKER)
        for (const parent of this.of(ask.asker))
          if (this.isActive(parent)) parent.waitingOn.add(ask.id);
      void this.handOver(ask.teammate.id);
    });
  }

  /** Whether `chat` itself asked this teammate about pull request `number` and waits for the answer. */
  isAskedAbout(chat: string, teammateId: string, number: number): boolean {
    const names = new RegExp(`(?:#|/pull/)${String(number)}\\b`);
    return [...this.asks.values()].some(
      ({ asker, teammate, prompt }) =>
        asker === chat && teammate.id === teammateId && names.test(prompt),
    );
  }

  /** The ids of the teammates Bot waits to hear from. */
  answeringBot(include: (id: string) => boolean): Set<string> {
    const waiting = [...this.asks.values()].filter(
      ({ id, asker }) => asker === BOT_ASKER && include(id),
    );
    return new Set(waiting.map(({ teammate }) => teammate.id));
  }

  /** Ask ids Bot still has a saved report or live ask for, so boot recovery leaves them waiting. */
  pendingBotAsks(): ReadonlySet<string> {
    const ids = new Set<string>();
    for (const { ask } of this.reports.answersFor(BOT_ASKER)) if (ask !== undefined) ids.add(ask);
    for (const { id, asker } of this.asks.values()) if (asker === BOT_ASKER) ids.add(id);
    return ids;
  }

  /** Teammate-to-teammate handoffs already in the chain that woke `chat`. */
  handoffsOf(chat: string): number {
    const active = this.of(chat).filter((ask) => this.isActive(ask));
    if (active.length > 0) return Math.max(...active.map((ask) => ask.handoffs));
    const startedBy = this.host.summary(chat)?.startedBy;
    return startedBy?.by === 'chat' ? (startedBy.handoffs ?? 0) : 0;
  }

  /** Gives Bot each answer, one at a time, and again in the next run when `tell` did not return. */
  onBotAnswer(tell: (answer: TeammateAnswer) => Promise<void> | void): void {
    this.tellBot = tell;
    this.sendToBot();
  }

  /** What a teammate tells Bot unasked, such as what it found on its schedule. */
  async writeToBot({ appSessionId: chat, teammate }: SessionSummary, text: string): Promise<void> {
    if (!teammate) throw new Error('Only a teammate can write to Bot.');
    if (!this.tellBot || this.closed) throw new Error('Bot is not running now.');
    const { id, name, look } = teammate;
    await this.tellBot({
      id: `${UNASKED}${randomUUID()}`,
      teammate: { id, name, look },
      chat,
      text: clipReply(text),
    });
  }

  /** A chat stands idle: its turn may have answered something, and what waits for it can go in. */
  available(chat: string): void {
    if (this.asks.size === 0) return;
    this.settle(chat);
    const teammateId = ownTeammateId(this.host.summary(chat));
    if (teammateId !== undefined) void this.handOver(teammateId);
  }

  /** The last word of a chat that now rests, which answers what a Send now cut off. */
  turnEnded(chat: string, reply: string, failure: string | undefined): void {
    this.settle(chat);
    for (const ask of this.of(chat))
      if (ask.turn === 'cut-off' && ask.said === undefined) this.concluded(ask, reply, failure);
  }

  /** A chat a teammate started, or wrote to, works for whatever its turn answers. */
  helping(chat: string, helper: string): void {
    for (const ask of this.of(chat)) if (this.isActive(ask)) ask.helpers.add(helper);
  }

  /** The running reply was stopped, with what it answers. What others still work on goes on, and what waits in line goes in next. */
  replyStopped(chat: string): void {
    for (const ask of this.of(chat)) if (this.isActive(ask)) this.endStopped(ask);
  }

  /** The chat was closed with all it worked on. */
  chatClosed(chat: string): void {
    for (const ask of this.of(chat)) this.endStopped(ask);
    for (const ask of [...this.asks.values()])
      if (ask.asker === chat) this.dropAsker(ask, 'The chat that asked was stopped.');
  }

  /**
   * Ends only what `asker` asked here, if anything. Says whether that ends the running turn,
   * which can answer other chats too, and which helpers nobody else needs.
   */
  stoppedBy(
    asker: string,
    chat: string,
  ): { endsTurn: boolean; helpers: ReadonlySet<string> } | undefined {
    const own = this.of(chat).filter((ask) => ask.asker === asker);
    if (own.length === 0) return undefined;
    const others = this.of(chat).filter((ask) => ask.asker !== asker);
    const isRunning = (asks: Ask[]) => asks.some((ask) => this.isActive(ask));
    const endsTurn = isRunning(own) && !isRunning(others);
    const workers = (asks: Ask[]) =>
      asks.flatMap(({ helpers, waitingOn }) => [...helpers, ...waitingOn]);
    const helpers = new Set(workers(own));
    for (const needed of workers(others)) helpers.delete(needed);
    for (const ask of own) this.endStopped(ask);
    for (const id of helpers) {
      const asked = this.asks.get(id);
      if (asked) this.dropAsker(asked, 'The chat that asked was stopped.');
    }
    this.reports.withdraw(chat, helpers);
    return { endsTurn, helpers };
  }

  /** The teammate was removed: end every ask for it and forget what its chats asked others. */
  removed(teammateId: string): void {
    for (const ask of [...this.asks.values()]) {
      if (ask.teammate.id === teammateId)
        this.end(ask, 'failed', `${ask.teammate.name} was removed.`);
      else if (ask.asker !== BOT_ASKER && this.host.summary(ask.asker)?.teammate?.id === teammateId)
        this.dropAsker(ask, 'The teammate that asked was removed.');
    }
  }

  close(): void {
    this.closed = true;
    clearTimeout(this.timer);
    for (const { sent } of this.asks.values()) sent?.reject(new Error('DROIDEX is closing.'));
    this.asks.clear();
  }

  private of(chat: string): Ask[] {
    return [...this.asks.values()].filter((ask) => ask.chat === chat);
  }

  private isActive({ said, turn }: Ask): boolean {
    return (
      said === undefined &&
      (turn === 'going-in' ||
        turn === 'cut-off' ||
        (turn !== undefined && (!turn.ended || turn.ended === 'cut-off')))
    );
  }

  private dropAsker(ask: Ask, reason: string): void {
    this.forget(ask);
    const { sent } = ask;
    ask.sent = undefined;
    sent?.reject(new Error(reason));
  }

  private dropIfRemoved(ask: Ask): boolean {
    if (ask.asker === BOT_ASKER || !isHidden(this.host.organization(ask.asker))) return false;
    this.dropAsker(ask, 'The chat that asked was removed.');
    return true;
  }

  private bind(ask: Ask, chat: string, text: string): void {
    if (ask.chat === chat) return;
    if (ask.chat !== undefined)
      this.reports.forgetAsk(ask.asker, { source: ask.chat, ask: ask.id });
    ask.chat = chat;
    ask.text = text;
    this.reports.expect(
      ask.asker,
      { source: chat, ask: ask.id },
      `DROIDEX was closed before ${ask.teammate.name} answered. Ask again if it still matters.`,
      ask.reportBack === false,
    );
  }

  private async handOver(teammateId: string): Promise<void> {
    if (this.closed || this.handing.has(teammateId)) return;
    this.handing.add(teammateId);
    try {
      for (;;) {
        const ask = [...this.asks.values()].find(
          ({ teammate, turn }) => teammate.id === teammateId && turn === undefined,
        );
        if (!ask) return;
        const sent = await this.hand(ask).catch((error: unknown) => {
          this.fail(ask, errMsg(error));
          return undefined;
        });
        if (!sent) continue;
        ask.sent?.resolve(sent);
        ask.sent = undefined;
        if (sent.delivery !== 'waiting') continue;
        for (const other of [...this.asks.values()]) {
          if (other.teammate.id !== teammateId || other.turn !== undefined) continue;
          if (this.dropIfRemoved(other)) continue;
          this.bind(other, sent.chat, other.text);
          other.sent?.resolve({ chat: sent.chat, delivery: 'waiting' });
          other.sent = undefined;
        }
        this.lookAgain();
        return;
      }
    } finally {
      this.handing.delete(teammateId);
    }
  }

  /** Undefined once the ask is over, whoever ended it. */
  private async hand(ask: Ask): Promise<SentAsk | undefined> {
    const { id, teammate, prompt } = ask;
    const isCurrent = () => this.asks.get(id) === ask;
    if (this.dropIfRemoved(ask)) return undefined;
    const reached = await this.host.conversations.reach(teammate.id, prompt);
    if (!isCurrent()) return undefined;
    const { chat } = reached;
    this.bind(ask, chat, reached.prompt);
    const waiting = { chat, delivery: 'waiting' } as const;
    if (this.host.isBlocked(chat) || this.host.summary(chat)?.streaming) return waiting;
    ask.turn = 'going-in';
    const receipt = await this.host.deliver(chat, ask.text, isCurrent);
    ask.turn = undefined;
    if (receipt.status === 'accepted') {
      const isFreshAsk = ask.handoffs === 0;
      if (isFreshAsk) this.reports.addressed(chat);
      ask.turn = receipt.turn ?? 'cut-off';
      void receipt.settled.then(() => {
        this.settle(chat);
        void this.handOver(teammate.id);
      });
      return { chat, delivery: 'started' };
    }
    if (receipt.status === 'busy') return waiting;
    if (receipt.status === 'cancelled') return undefined;
    throw new Error(`${teammate.name} could not be reached: ${receipt.error}`);
  }

  /** Reports reached the teammate, so what they were made for is answered by the turn that took them. */
  private goOn(
    chat: string,
    delivered: readonly { source: string; ask?: string }[],
    turn: TurnReport | undefined,
  ): void {
    for (const ask of this.of(chat)) {
      let came = false;
      for (const { source, ask: askId } of delivered)
        if (askId ? ask.waitingOn.delete(askId) : ask.helpers.delete(source)) came = true;
      if (!came) continue;
      ask.turn = turn ?? 'cut-off';
      ask.said = undefined;
    }
    this.settle(chat);
  }

  private settle(chat: string): void {
    for (const ask of this.of(chat)) {
      const { turn, said } = ask;
      if (turn === undefined || turn === 'going-in') continue;
      if (turn !== 'cut-off' && !turn.ended) continue;
      // Send now stopped it for another message. What the teammate says after that covers both.
      if (turn !== 'cut-off' && turn.ended === 'cut-off') ask.turn = 'cut-off';
      else if (said !== undefined) this.concluded(ask, said, undefined);
      else if (turn !== 'cut-off')
        this.concluded(
          ask,
          turn.reportReply,
          turn.ended === 'failed' ? (turn.reportError ?? 'The turn failed.') : undefined,
        );
    }
  }

  private concluded(ask: Ask, reply: string, failure: string | undefined): void {
    if (failure === undefined && this.isHelped(ask)) {
      ask.said = reply;
      this.lookAgain();
      return;
    }
    if (failure !== undefined) this.fail(ask, failure);
    else if (!reply.trim())
      this.fail(ask, `${ask.teammate.name} ended its turn without an answer.`);
    else this.answer(ask, 'finished', clipReply(reply));
  }

  private isHelped({ chat, helpers, waitingOn }: Ask): boolean {
    if (chat === undefined || (helpers.size === 0 && waitingOn.size === 0)) return false;
    // At the wake cap no helper wakes it again before the user writes.
    if ((this.host.summary(chat)?.reportWakes ?? 0) >= REPORT_WAKE_LIMIT) return false;
    return (
      [...waitingOn].some((id) => this.asks.has(id) || this.reports.isWaiting({ ask: id }, chat)) ||
      [...helpers].some(
        (helper) =>
          this.host.starts.isOnItsWay(helper) ||
          this.host.summary(helper)?.streaming === true ||
          this.reports.isWaiting(helper, chat),
      )
    );
  }

  private fail(ask: Ask, reason: string): void {
    this.end(ask, 'failed', reason);
  }

  private endStopped(ask: Ask): void {
    this.end(ask, 'stopped', `${ask.teammate.name} was stopped.`);
  }

  private end(ask: Ask, outcome: 'failed' | 'stopped', reason: string): void {
    if (this.asks.get(ask.id) !== ask) return;
    if (!ask.sent) {
      this.answer(ask, outcome, reason);
      return;
    }
    // Whoever asked still waits for the send itself, and hears it there.
    this.dropAsker(ask, reason);
  }

  private answer(ask: Ask, outcome: StoredReport['outcome'], text: string): void {
    const { id, asker, chat: source, reportBack } = ask;
    if (source === undefined) return;
    this.asks.delete(id);
    this.reports.answered(asker, {
      source,
      ask: id,
      outcome,
      text,
      ...(reportBack === false ? { quiet: true } : {}),
    });
    if (asker === BOT_ASKER) this.sendToBot();
  }

  private forget(ask: Ask): void {
    this.asks.delete(ask.id);
    if (ask.chat !== undefined)
      this.reports.forgetAsk(ask.asker, { source: ask.chat, ask: ask.id });
  }

  /** What no event tells of: a free runtime, an answered approval, a helper that stopped without a report. */
  private lookAgain(): void {
    if (this.closed || this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      for (const { chat } of [...this.asks.values()]) if (chat !== undefined) this.available(chat);
      if (this.tellBot && this.reports.answersFor(BOT_ASKER).length > 0) this.sendToBot();
    }, SETTLE_MS);
    (this.timer as { unref?: () => void }).unref?.();
  }

  private sendToBot(): void {
    this.telling = this.telling
      .then(async () => {
        await this.host.whenChatsKnown();
        for (const report of this.reports.answersFor(BOT_ASKER)) {
          const teammate = this.host.summary(report.source)?.teammate;
          if (!this.tellBot || this.closed) return;
          if (teammate && report.ask !== undefined) {
            const { id, name, look } = teammate;
            await this.tellBot({
              id: report.ask,
              teammate: { id, name, look },
              chat: report.source,
              text: report.text,
              ...(report.outcome !== 'finished' ? { failed: true } : {}),
            });
          }
          if (report.ask !== undefined)
            this.reports.forgetAsk(BOT_ASKER, { source: report.source, ask: report.ask });
        }
      })
      .catch((error: unknown) => {
        console.warn(`Bot could not take in an answer: ${errMsg(error)}`);
        this.lookAgain();
      });
  }
}
