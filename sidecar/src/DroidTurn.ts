import {
  AgentTurnCompletionReason,
  convertNotificationToStreamMessage,
  DroidWorkingState,
  StreamStateTracker,
  TokenUsageSchema,
  type DroidStreamEvent,
} from '@factory/droid-sdk/node';
import { z } from 'zod';
import { extractNotification } from './normalize.js';
import { isSlashCommand } from './providers/catalog.js';
import type { SteerOutcome } from './providers/session.js';
import { STEER_MESSAGE_PREFIX } from './sessionTranscriptParser.js';

type TrackerMessage = Parameters<StreamStateTracker['processMessage']>[0];
type TrackerToolInput = Extract<TrackerMessage, { type: 'tool_use' }>['toolInput'];

const turnCompletedSchema = z.object({
  type: z.literal('agent_turn_completed'),
  turnId: z.string().optional(),
  unstarted: z.boolean().optional(),
  reason: z.nativeEnum(AgentTurnCompletionReason),
  tokenUsage: TokenUsageSchema.optional(),
  durationMs: z.number().nonnegative().optional(),
  turnCount: z.number().int().nonnegative().optional(),
  turnAssistantMessageCount: z.number().int().nonnegative().optional(),
});

export type ParsedTurnCompleted = z.infer<typeof turnCompletedSchema>;

export function parseTurnCompleted(raw: unknown): ParsedTurnCompleted | undefined {
  const parsed = turnCompletedSchema.safeParse(raw);
  return parsed.success ? parsed.data : undefined;
}

export function completeTurnFromParsed(
  tracker: StreamStateTracker,
  completed: ParsedTurnCompleted,
): Extract<DroidStreamEvent, { type: 'result' }> {
  const turnCount = completed.turnAssistantMessageCount ?? completed.turnCount;
  return tracker.completeTurn({
    reason: completed.reason,
    ...(completed.tokenUsage === undefined ? {} : { tokenUsage: completed.tokenUsage }),
    ...(completed.durationMs === undefined ? {} : { durationMs: completed.durationMs }),
    ...(turnCount === undefined ? {} : { turnCount }),
  });
}

export function completeTurnFromNotification(
  tracker: StreamStateTracker,
  raw: unknown,
  expectedTurnId?: string,
): Extract<DroidStreamEvent, { type: 'result' }> | undefined {
  const completed = parseTurnCompleted(raw);
  if (!completed) return undefined;
  if (
    expectedTurnId !== undefined &&
    completed.turnId !== undefined &&
    completed.turnId !== expectedTurnId
  )
    return undefined;
  return completeTurnFromParsed(tracker, completed);
}

// Returns the request IDs named by a queued_messages_discarded frame, or
// undefined when an older daemon sent an unscoped drain. An empty
// drainedRequestIds list marks the legacy duplicate of
// queued_message_handed_back and returns [].
export function discardedRequestIds(raw: Record<string, unknown>): string[] | undefined {
  if (Array.isArray(raw.drainedRequestIds)) {
    return raw.drainedRequestIds.filter((id): id is string => typeof id === 'string');
  }
  if (Array.isArray(raw.messages)) {
    const ids: string[] = [];
    for (const item of raw.messages as unknown[]) {
      if (item && typeof item === 'object' && 'requestId' in item) {
        const requestId = (item as { requestId?: unknown }).requestId;
        if (typeof requestId === 'string') ids.push(requestId);
      }
    }
    if (ids.length > 0) return ids;
  }
  if (typeof raw.requestId === 'string') return [raw.requestId];
  return undefined;
}

// Notices of Droid working on its loop. A busy working state counts too; an
// error does not, since a loop can fail before it takes up a steer.
const LOOP_OUTPUT: ReadonlySet<unknown> = new Set([
  'assistant_text_delta',
  'thinking_text_delta',
  'tool_call',
  'tool_result',
  'tool_progress_update',
]);

interface PendingSteerDelivery {
  resolve: (delivered: SteerOutcome) => void;
  received: boolean;
  withdrawalRequested?: boolean;
  cancellation?: Promise<boolean>;
  outcome?: SteerOutcome;
}

// One app turn may span several Droid loops. Only its final result settles it.
export class DroidTurn {
  private readonly deliveries = new Map<string, PendingSteerDelivery>();
  private readonly tracker: StreamStateTracker;
  private readonly tail: unknown[] = [];
  private wake: (() => void) | undefined;
  private mainEnded = false;
  private busy = false;
  // Droid completes every real turn explicitly and does not emit idle between
  // loops. An idle that arrives without that completion is therefore only the
  // fallback end of a stream Droid left open; the numbered idle lets the SDK
  // event stream reach the same boundary before the tail takes over.
  private mainIdles = 0;
  private openMainLoopIdle: number | undefined;
  private consumedMainIdles = 0;
  // A delivered steer whose reply loop has not yet run to idle. Droid can show
  // the message before that loop starts: while idle, or in a loop that then
  // fails or goes idle without working on it. Stop releases a wait for good.
  private loopOwed = false;
  private outputSinceDelivery = false;
  private stopped = false;
  private acceptingSteers = true;
  private interrupting: Promise<void> | undefined;
  private result: Extract<DroidStreamEvent, { type: 'result' }> | undefined;

  constructor(sessionId: string) {
    this.tracker = new StreamStateTracker({ sessionId, startedAt: Date.now() });
  }

  steer(
    sendSteer: (params: { text: string; messageId: string }) => Promise<unknown>,
    text: string,
    steerId: string,
  ): Promise<SteerOutcome> {
    // Leading slash commands can fail without a delivery or discard notice.
    if (!this.acceptingSteers || this.interrupting || isSlashCommand(text))
      return Promise.resolve(false);
    const messageId = `${STEER_MESSAGE_PREFIX}${steerId}`;
    const delivered = new Promise<SteerOutcome>((resolve) =>
      this.deliveries.set(messageId, { resolve, received: false }),
    );
    void sendSteer({ text, messageId }).catch(() => {
      this.settle(messageId, false);
    });
    return delivered;
  }

  async withdrawSteer(
    steerId: string,
    deleteQueued: (messageId: string) => Promise<boolean>,
  ): Promise<boolean> {
    const messageId = `${STEER_MESSAGE_PREFIX}${steerId}`;
    const delivery = this.deliveries.get(messageId);
    if (!delivery || delivery.received || this.stopped) return false;
    delivery.withdrawalRequested = true;
    // Concurrent retries share the same daemon delete request.
    delivery.cancellation ??= deleteQueued(messageId).catch(() => false);
    const removed = await delivery.cancellation;
    delete delivery.cancellation;
    // A failed withdrawal must not claim a later deletion or discard.
    if (!removed) delete delivery.withdrawalRequested;
    // Only an explicit delete confirmation settles as 'withdrawn'. If Stop
    // already cleared the local delivery while the delete was in flight, the
    // daemon's removed: true confirmation still proves the prompt was deleted
    // before delivery so the composer can restore the draft.
    if (removed && !this.isReceived(delivery)) {
      this.settle(messageId, 'withdrawn');
      return true;
    }
    return delivery.outcome === 'withdrawn';
  }

  interrupt(sendInterrupt: () => Promise<void>): Promise<void> {
    if (this.interrupting) return this.interrupting;
    this.interrupting = sendInterrupt()
      .then(() => {
        this.dropSteers();
      })
      .finally(() => {
        this.interrupting = undefined;
        this.wake?.();
      });
    return this.interrupting;
  }

  observe(notification: Record<string, unknown>): void {
    if (this.stopped) return;
    const raw = extractNotification(notification);
    if (!raw || typeof raw !== 'object' || !('type' in raw)) return;
    if (this.observeSteerRemoval(raw)) return;
    if (raw.type === 'agent_turn_completed') {
      // An unstarted completion only settles a rejected/aborted queued
      // submission and must never end an unrelated foreground turn.
      if ('unstarted' in raw && raw.unstarted === true) {
        if ('turnId' in raw && typeof raw.turnId === 'string') this.settle(raw.turnId, false);
        return;
      }
      this.mainEnded = true;
      this.busy = false;
      if (this.outputSinceDelivery) this.loopOwed = false;
    }
    if (raw.type === 'create_message' && 'message' in raw) this.observeDelivery(raw.message);
    if (LOOP_OUTPUT.has(raw.type)) this.outputSinceDelivery = true;
    const wasMainEnded = this.mainEnded;
    if (
      raw.type === 'droid_working_state_changed' &&
      'newState' in raw &&
      typeof raw.newState === 'string'
    )
      this.observeState(raw.newState);
    // The SDK owns the main loop. Buffer later notices even before its iterator
    // drains. The main loop's own idle still wakes a tail already waiting on it.
    if (!wasMainEnded) {
      this.wake?.();
      return;
    }
    this.tail.push(raw);
    this.wake?.();
  }

  private observeDelivery(message: unknown): void {
    if (
      message &&
      typeof message === 'object' &&
      'role' in message &&
      message.role === 'user' &&
      'id' in message &&
      typeof message.id === 'string'
    ) {
      const delivery = this.deliveries.get(message.id);
      if (!delivery || delivery.received) return;
      // Loop bookkeeping follows raw notices; the row waits for ordered consumption.
      delivery.received = true;
      this.loopOwed = true;
      this.outputSinceDelivery = false;
    }
  }

  private observeState(newState: string): void {
    const wasBusy = this.busy;
    this.busy = newState !== 'idle';
    if (this.busy) {
      this.outputSinceDelivery = true;
      return;
    }
    if (!this.mainEnded) {
      this.mainIdles += 1;
      if (wasBusy) this.openMainLoopIdle = this.mainIdles;
    }
    if (wasBusy) {
      this.mainEnded = true;
      if (this.outputSinceDelivery) this.loopOwed = false;
    }
  }

  // Counts this SDK event if it is an idle, and says whether that idle ends a
  // main loop whose completion notice never arrived. Raw notices run ahead of
  // the SDK, so idles are counted as it yields them: once per event, in order.
  consumeIdleEndsOpenLoop(event: DroidStreamEvent): boolean {
    if (event.type !== 'working_state_changed' || event.state !== DroidWorkingState.Idle)
      return false;
    this.consumedMainIdles += 1;
    return this.consumedMainIdles === this.openMainLoopIdle;
  }

  observeMainEvent(event: DroidStreamEvent): void {
    if (event.type === 'user') this.settle(event.message.id, true);
    if (event.type === 'result' && this.deliveries.size === 0 && !this.loopOwed) {
      this.mainEnded = true;
      this.busy = false;
    }
    if (event.type === 'tool_call') {
      this.tracker.processMessage({
        type: 'tool_use',
        toolUseId: event.toolUseId,
        toolName: event.name,
        toolInput: event.input as TrackerToolInput,
      });
      return;
    }
    if (event.type !== 'tool_call_delta') return;
    this.tracker.processMessage({
      type: 'tool_use',
      toolUseId: event.toolUse.id,
      toolName: event.toolUse.name,
      toolInput: event.toolUse.input as TrackerToolInput,
    });
  }

  async *streamTail(): AsyncGenerator<DroidStreamEvent, void, undefined> {
    try {
      while (
        this.tail.length > 0 ||
        (!this.stopped &&
          (this.deliveries.size > 0 || this.busy || this.loopOwed || this.interrupting))
      ) {
        if (this.tail.length > 0) {
          yield* this.trackTailNotification(this.tail.shift());
          continue;
        }
        await new Promise<void>((resolve) => {
          this.wake = resolve;
        });
        this.wake = undefined;
      }
    } finally {
      // Close admission before async-generator completion becomes observable.
      this.acceptingSteers = false;
    }
  }

  private *trackTailNotification(raw: unknown): Generator<DroidStreamEvent> {
    const completed = completeTurnFromNotification(this.tracker, raw);
    if (completed) {
      this.result = completed;
      return;
    }
    const converted = convertNotificationToStreamMessage(raw);
    if (!converted) return;
    for (const event of Array.isArray(converted) ? converted : [converted]) {
      if (event.type === 'user') this.settle(event.message.id, true);
      const { message, additional } = this.tracker.processMessage(event);
      for (const extra of additional) {
        if (extra.type === 'result') this.result = extra;
      }
      // Internal frames are not SDK stream events.
      if (message?.type === 'result') this.result = message;
      if (
        message &&
        message.type !== 'create_message' &&
        message.type !== 'structured_output' &&
        message.type !== 'tool_use' &&
        message.type !== 'result'
      )
        yield message;
    }
  }

  finalResult(mainResult: DroidStreamEvent | undefined): DroidStreamEvent | undefined {
    if (this.result && mainResult?.type === 'result')
      return {
        ...this.result,
        turnCount: (mainResult.turnCount ?? 0) + (this.result.turnCount ?? 0),
      };
    return this.result ?? mainResult;
  }

  get isStopped(): boolean {
    return this.stopped;
  }

  stop(): void {
    this.stopped = true;
    this.dropSteers();
  }

  private observeSteerRemoval(raw: Record<string, unknown>): boolean {
    if (raw.type === 'queued_messages_discarded') {
      const ids = discardedRequestIds(raw);
      if (ids) {
        for (const id of ids) this.settle(id, false);
      } else {
        this.dropSteers();
      }
      return true;
    }
    if (raw.type === 'queued_message_handed_back' && typeof raw.requestId === 'string') {
      this.settle(raw.requestId, false);
      return true;
    }
    if (raw.type === 'user_message_settled' && typeof raw.requestId === 'string') {
      if (raw.cause === 'deleted') {
        const delivery = this.deliveries.get(raw.requestId);
        if (delivery)
          this.settle(raw.requestId, delivery.withdrawalRequested ? 'withdrawn' : false);
      } else if (typeof raw.cause === 'string' && raw.cause !== 'taken_in') {
        this.settle(raw.requestId, false);
      }
      return true;
    }
    return false;
  }

  // Wakes the tail even with no waiter left to settle: an owed loop may have
  // been all it was waiting for.
  private dropSteers(): void {
    this.acceptingSteers = false;
    this.loopOwed = false;
    for (const messageId of this.deliveries.keys()) this.settle(messageId, false);
    this.wake?.();
  }

  private isReceived(delivery: { readonly received: boolean }): boolean {
    return delivery.received;
  }

  private settle(messageId: string, outcome: SteerOutcome): void {
    const delivery = this.deliveries.get(messageId);
    if (!delivery) return;
    // A rejection or interrupt cannot undo an echo still waiting behind output.
    if (outcome !== true && delivery.received && !this.stopped) return;
    const finalOutcome: SteerOutcome =
      outcome !== true && delivery.received ? 'unconfirmed' : outcome;
    delivery.outcome = finalOutcome;
    delivery.resolve(finalOutcome);
    this.deliveries.delete(messageId);
    this.wake?.();
  }
}
