import type { SessionPrompt } from './SessionLifecycle.js';
import type { SessionSummary } from '@droidex/protocol';
import type { NormalizedEvent } from './normalize.js';
import { userPromptDisplay } from './sessionTranscriptParser.js';

export type SessionCloseMode = 'discard-pending' | 'preserve-pending';
export interface TurnReport {
  /** What the user sent from a composer to start it. Empty when nothing was. */
  prompt: string;
  reportReply: string;
  reportError?: string;
  /** Set as it ends: `cut-off` by a Stop or a Send now. */
  ended?: 'finished' | 'failed' | 'cut-off';
}
export interface TypedTurn extends TurnReport {
  deferredEnd?: { turn: DelegatedTurn; error?: string };
  autoFix?: boolean;
  /** The pull request an Auto-fix turn was woken about, which it may merge. */
  watchedPr?: string;
  refused?: boolean;
  readonly identity: symbol;
}
export interface DelegatedTurn extends TurnReport {
  readonly identity: symbol;
}
type TypedOwner =
  | { kind: 'preparing'; turn: TypedTurn }
  | { kind: 'running'; turn: TypedTurn; promise: Promise<void> };
interface DelegatedOwner {
  turn: DelegatedTurn;
  open: boolean;
  settled: Promise<void>;
}
type Activity =
  | { kind: 'idle' }
  | { kind: 'settling' }
  | { kind: 'typed'; typed: TypedOwner }
  | { kind: 'delegated'; delegated: DelegatedOwner }
  | { kind: 'overlapping'; typed: TypedOwner; delegated: DelegatedOwner };
type Runtime =
  | { kind: 'live'; activity: Activity }
  | { kind: 'closing'; mode: SessionCloseMode; activity: Activity };

export interface StopAttempt {
  generation: number;
  active: boolean;
}

export class PrimaryTurnState {
  private runtime: Runtime = { kind: 'live', activity: { kind: 'idle' } };
  private stopRequested = false;
  private sendNowRequested = false;
  private stopped: boolean;
  private turnGeneration = 0;
  private sends: SessionPrompt[] = [];
  private heldSteers: SessionPrompt[] = [];
  private latestDelegatedTurn: DelegatedTurn | undefined;
  private interrupt: Promise<void> | undefined;
  constructor(stopped = false) {
    this.stopped = stopped;
  }
  recordReportEvent(turn: TypedTurn | DelegatedTurn | undefined, event: NormalizedEvent): void {
    const row = event.transcript;
    if (!turn || event.childOwner || row?.role !== 'primary' || row.author === 'user') return;
    if (row.kind === 'tool_call') turn.reportReply = '';
    if (row.kind === 'text') turn.reportReply += row.text ?? '';
    if (row.kind === 'error') turn.reportError = row.text;
  }
  /** What it says after the user wrote into its turn is another message. */
  recordSteer(): void {
    for (const turn of [this.typed?.turn, this.delegated?.turn])
      if (turn?.reportReply) turn.reportReply += '\n\n';
  }

  private get typed(): TypedOwner | undefined {
    const activity = this.runtime.activity;
    return activity.kind === 'typed' || activity.kind === 'overlapping'
      ? activity.typed
      : undefined;
  }

  private get delegated(): DelegatedOwner | undefined {
    const activity = this.runtime.activity;
    return activity.kind === 'delegated' || activity.kind === 'overlapping'
      ? activity.delegated
      : undefined;
  }

  get streaming(): boolean {
    return this.runtime.activity.kind !== 'idle';
  }
  get turnPromise(): Promise<void> | undefined {
    const typed = this.typed;
    return typed?.kind === 'running' ? typed.promise : undefined;
  }
  get hasTypedTurn(): boolean {
    return this.typed !== undefined;
  }
  get typedTurn(): TypedTurn | undefined {
    return this.typed?.turn;
  }
  get delegatedTurn(): DelegatedTurn | undefined {
    return this.latestDelegatedTurn;
  }
  get delegatedTurnOpen(): boolean {
    return this.delegated?.open === true;
  }
  get delegatedTurnSettled(): Promise<void> | undefined {
    return this.delegated?.settled;
  }
  get closeMode(): SessionCloseMode | undefined {
    return this.runtime.kind !== 'live' ? this.runtime.mode : undefined;
  }
  get interrupting(): boolean {
    return this.stopRequested;
  }
  get interruptingToSend(): boolean {
    return this.sendNowRequested;
  }
  get sendNowInterrupt(): Promise<void> | undefined {
    return this.interrupt;
  }
  get pendingSends(): readonly SessionPrompt[] {
    return this.sends;
  }
  get steers(): readonly SessionPrompt[] {
    return this.heldSteers;
  }
  /** Everything the model has not taken yet, in the order it was sent. */
  get untaken(): readonly SessionPrompt[] {
    return [...new Set([...this.heldSteers, ...this.sends])].sort((a, b) => a.order - b.order);
  }

  private setOwners(typed: TypedOwner | undefined, delegated: DelegatedOwner | undefined): void {
    if (typed && delegated) this.runtime.activity = { kind: 'overlapping', typed, delegated };
    else if (typed) this.runtime.activity = { kind: 'typed', typed };
    else if (delegated) this.runtime.activity = { kind: 'delegated', delegated };
    else this.runtime.activity = { kind: 'settling' };
  }

  beginTypedTurn(prompt = ''): TypedTurn {
    if (this.closeMode || this.typed || this.interrupt)
      throw new Error('Primary typed turn already owned, interrupting or closing');
    this.turnGeneration += 1;
    this.stopped = false;
    const turn = { identity: Symbol('typed turn'), prompt, reportReply: '' };
    this.setOwners({ kind: 'preparing', turn }, this.delegated);
    return turn;
  }

  attachTypedPromise(turn: TypedTurn, promise: Promise<void>): void {
    if (this.typed?.turn !== turn) throw new Error('Primary typed turn is no longer current');
    this.setOwners({ kind: 'running', turn, promise }, this.delegated);
  }

  endTypedTurn(turn: TypedTurn, failed = false): boolean {
    if (this.typed?.turn !== turn) return false;
    if (this.stopRequested && !this.sendNowRequested && this.sends.length === 0)
      this.stopped = true;
    if (this.stopRequested || this.sendNowRequested) turn.ended = 'cut-off';
    else turn.ended = failed ? 'failed' : 'finished';
    this.setOwners(undefined, this.delegated);
    return !this.delegated;
  }

  beginDelegatedTurn(settled: Promise<void>): DelegatedTurn {
    if (this.closeMode) throw new Error('Primary session is closing');
    this.turnGeneration += 1;
    this.stopped = false;
    // Codex can start a voice turn before the previous typed stream drains.
    if (this.typed) {
      this.typed.turn.autoFix = false;
      this.typed.turn.deferredEnd = undefined;
    }
    const turn = { identity: Symbol('delegated turn'), prompt: '', reportReply: '' };
    this.latestDelegatedTurn = turn;
    this.setOwners(this.typed, { turn, open: true, settled });
    return turn;
  }

  endDelegatedTurn(): void {
    if (this.delegated) this.delegated.open = false;
  }

  isCurrentDelegated(turn: DelegatedTurn | undefined): boolean {
    return this.latestDelegatedTurn === turn;
  }

  releaseDelegatedTurn(turn: DelegatedTurn | undefined): boolean {
    if (!this.delegated || this.delegated.turn !== turn) return false;
    if (this.stopRequested && !this.sendNowRequested && this.sends.length === 0)
      this.stopped = true;
    this.setOwners(this.typed, undefined);
    return true;
  }

  requestStop(intake = false): StopAttempt {
    const active = this.streaming || intake;
    this.stopRequested = true;
    return { generation: this.turnGeneration, active };
  }
  clearStop(): void {
    this.stopRequested = false;
  }
  acknowledgeStop(stop: StopAttempt): boolean {
    if (this.turnGeneration !== stop.generation) return false;
    if (stop.active && this.sends.length === 0 && !this.sendNowRequested) this.stopped = true;
    if (!this.streaming) this.clearStop();
    return true;
  }
  setStopped(stopped: boolean): void {
    this.stopped = stopped;
  }
  requestSendNow(): void {
    this.sendNowRequested = true;
  }
  refuseSendNow(): void {
    this.sendNowRequested = false;
  }
  trackSendNowInterrupt(promise: Promise<void>): void {
    this.interrupt = promise;
  }
  releaseSendNowInterrupt(promise: Promise<void>): void {
    if (this.interrupt === promise) this.interrupt = undefined;
  }

  settle(): boolean {
    // Duplicate settlement must not publish or drain the queue again.
    if (this.typed || this.delegated || this.interrupt || this.runtime.activity.kind === 'idle')
      return false;
    this.runtime.activity = { kind: 'idle' };
    this.stopRequested = false;
    this.sendNowRequested = false;
    return true;
  }

  beginClose(mode: SessionCloseMode): void {
    const effectiveMode = this.closeMode === 'discard-pending' ? 'discard-pending' : mode;
    this.runtime = { kind: 'closing', mode: effectiveMode, activity: this.runtime.activity };
    if (effectiveMode === 'discard-pending') this.clearQueue();
  }
  reopenAfterFailedClose(): void {
    this.runtime = { kind: 'live', activity: this.runtime.activity };
  }
  beginFailedOpenCleanup(): void {
    this.runtime = { kind: 'closing', mode: 'discard-pending', activity: this.runtime.activity };
  }

  queueSend(prompt: SessionPrompt): void {
    this.sends.push(prompt);
  }
  holdSteer(prompt: SessionPrompt): void {
    this.heldSteers.push(prompt);
  }
  takeNext(): SessionPrompt | undefined {
    return this.sends.shift();
  }
  requeueFirst(prompts: readonly SessionPrompt[]): void {
    this.sends.unshift(...prompts);
  }
  prioritizeForSendNow(steerId: string): SessionPrompt | undefined {
    const { untaken } = this;
    const prompt = untaken.find((pending) => pending.steerId === steerId);
    if (!prompt) return undefined;
    // Harness ownership lasts until delivery or cancellation settles.
    this.sends = [prompt, ...untaken.filter((pending) => pending !== prompt)];
    return prompt;
  }
  takeAllPending(): SessionPrompt[] {
    return this.sends.splice(0);
  }
  clearPending(): void {
    this.sends = [];
  }
  clearQueue(): void {
    this.sends = [];
    this.heldSteers = [];
  }
  removePending(prompt: SessionPrompt): boolean {
    return this.remove(this.sends, prompt);
  }
  removeSteer(prompt: SessionPrompt): boolean {
    return this.remove(this.heldSteers, prompt);
  }

  private remove(prompts: SessionPrompt[], prompt: SessionPrompt): boolean {
    const index = prompts.indexOf(prompt);
    if (index < 0) return false;
    prompts.splice(index, 1);
    return true;
  }

  summaryFields(
    canWithdrawSteer: boolean,
    publication: 'current' | 'stop-receipt' = 'current',
  ): Pick<SessionSummary, 'streaming' | 'queuedSends' | 'pendingSteers' | 'stopped'> &
    Partial<Pick<SessionSummary, 'phase'>> {
    const pendingSteers = this.untaken.flatMap((prompt) =>
      prompt.steerId && !prompt.onQuestionRow
        ? [
            {
              id: prompt.steerId,
              text: userPromptDisplay(prompt.text).text,
              canWithdraw: !this.heldSteers.includes(prompt) || canWithdrawSteer,
            },
          ]
        : [],
    );
    const stopped = this.stopped ? (true as const) : undefined;
    // Stop acknowledges the command before the runtime necessarily stops draining.
    if (publication === 'stop-receipt')
      return {
        phase: 'paused',
        streaming: false,
        queuedSends: this.sends.length,
        pendingSteers,
        stopped,
      };
    return { streaming: this.streaming, queuedSends: this.sends.length, pendingSteers, stopped };
  }
}
