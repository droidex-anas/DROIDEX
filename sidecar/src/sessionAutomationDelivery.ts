import { readFile } from 'node:fs/promises';
import type { AutomationDeliveryReceipt } from './automations/types.js';
import type { TurnReport } from './PrimaryTurnState.js';
import type {
  LiveSession,
  ScheduledTurnOptions,
  SessionLifecycleDependencies,
} from './SessionLifecycle.js';
import { objectValue } from './values.js';

export type DeliveryReconciliation = 'delivered' | 'not-delivered' | 'unknown';

interface DeliveryContext {
  dependencies: SessionLifecycleDependencies;
  canResume: () => boolean;
  /** Releases an idle runtime that is safe to release; false when none is. */
  makeRoom: (appSessionId: string) => Promise<boolean>;
  resume: (appSessionId: string) => Promise<LiveSession | undefined>;
  /** Why the last resume failed, when it failed rather than being cancelled or refused. */
  resumeError?: (appSessionId: string) => string | undefined;
  release?: (appSessionId: string) => Promise<void>;
  prepare?: ScheduledTurnOptions['prepare'];
  stopCount?: (appSessionId: string) => number;
  start: (
    appSessionId: string,
    prompt: string,
    delivery: ScheduledTurnDelivery,
    deliveryId?: string,
  ) => Promise<void>;
}

export interface ScheduledTurnDelivery {
  readonly deliveryId?: string;
  isCurrent: () => boolean;
  /** True once a Stop landed for the target chat after this delivery began. */
  wasStopped?: () => boolean;
  accepted: (turn?: TurnReport) => void;
  /** 'stale' and 'failed' decline dispatch; 'stopped' declines because a Stop
      landed before dispatch (cancels receipted deliveries, reports target busy
      to ordinary callers unless they withdrew); 'unknown' requires review
      because the runtime may have consumed the prompt without acknowledging it.
      `error` is what the provider said, when it said why. */
  declined: (reason: 'stale' | 'failed' | 'stopped' | 'unknown', error?: string) => void;
}

/**
 * Reconciles an unacknowledged delivery strictly by correlated `deliveryId`
 * markers over the full stored JSONL transcript, never by text or adjacent
 * provider output. Only a durable `delivery_accepted` record for that exact id
 * confirms `delivered`; a persisted user prompt row (or any corrupt line)
 * without one stays `unknown` so callers never duplicate an ambiguous turn.
 */
export function reconcileDeliveryFromJsonl(
  jsonl: string,
  deliveryId: string,
): DeliveryReconciliation {
  if (!deliveryId) return 'unknown';
  let prompted = false;
  let corrupt = false;
  for (const raw of jsonl.split('\n')) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      corrupt = true;
      continue;
    }
    const line = objectValue(parsed);
    if (!line) continue;
    if (line.type === 'delivery_accepted' && line.deliveryId === deliveryId) {
      return 'delivered';
    }
    const message = objectValue(line.message);
    if (line.type === 'message' && message?.role === 'user' && line.deliveryId === deliveryId) {
      prompted = true;
    }
  }
  return prompted || corrupt ? 'unknown' : 'not-delivered';
}

/** Reconciles a delivery against the complete transcript file on disk. */
export async function reconcileDelivery(
  transcriptPath: string,
  deliveryId: string,
): Promise<DeliveryReconciliation> {
  if (!deliveryId) return 'unknown';
  try {
    return reconcileDeliveryFromJsonl(await readFile(transcriptPath, 'utf8'), deliveryId);
  } catch {
    return 'unknown';
  }
}

/** Acceptance requires a runtime stream response, not merely a reserved turn. */
export async function deliverScheduledMessage(
  context: DeliveryContext,
  appSessionId: string,
  prompt: string,
  isCurrent: () => boolean,
  deliveryId?: string,
): Promise<AutomationDeliveryReceipt> {
  const d = context.dependencies;
  const initialStops = context.stopCount?.(appSessionId);
  const stopped = () =>
    initialStops !== undefined && context.stopCount?.(appSessionId) !== initialStops;
  // Until the runtime is given the prompt, a caller that withdrew the delivery
  // is told so, apart from a target that could not take it: nothing was sent.
  const refusal = (): AutomationDeliveryReceipt =>
    isCurrent()
      ? { status: 'unavailable', error: 'The scheduled target session is unavailable.' }
      : { status: 'cancelled' };
  const available = () => isCurrent() && !d.isShutdownStarted();
  const historical = d.registry.getCanonicalSummary(appSessionId);
  if (historical?.appSessionId !== appSessionId || !available()) return refusal();
  let live = d.registry.getLive(appSessionId);
  if (historical.provider === 'claude' || historical.provider === 'codex') {
    await d.syncOutsideTurns?.(appSessionId);
    live = d.registry.getLive(appSessionId);
    // Any other pending restart waits for the next typed prompt, since it can stop what the agent left running.
    if (live?.missesOutsideTurns && !isBusy(live, d)) await context.release?.(appSessionId);
    // A chat closed meanwhile must not be opened again.
    if (!available()) return refusal();
    if (stopped())
      return deliveryId ? { status: 'cancelled' } : { status: 'busy', retryOn: 'target' };
    live = d.registry.getLive(appSessionId);
  }
  if (!live) {
    if (!context.canResume()) {
      // At the runtime cap, an idle runtime that is safe to release makes room.
      if (!available()) return refusal();
      await context.makeRoom(appSessionId);
      if (!available()) return refusal();
      if (!context.canResume()) return { status: 'busy', retryOn: 'capacity' };
    }
    if (!(await context.resume(appSessionId))) {
      if (available() && !context.canResume()) return { status: 'busy', retryOn: 'capacity' };
      const error = context.resumeError?.(appSessionId);
      return error && isCurrent() ? { status: 'unavailable', error } : refusal();
    }
    if (!available()) return refusal();
    live = d.registry.getLive(appSessionId);
    if (live?.summary.providerSessionId !== (historical.providerSessionId ?? appSessionId))
      return refusal();
    if (stopped())
      return deliveryId ? { status: 'cancelled' } : { status: 'busy', retryOn: 'target' };
  }
  const captured = live;
  const provider = live.session;
  const current = () =>
    available() &&
    d.registry.getLive(appSessionId) === captured &&
    captured.session === provider &&
    !captured.turn.closeMode;
  if (isBusy(live, d)) return { status: 'busy', retryOn: 'target' };
  const settingsApplied = await d.applyPendingSessionSettings(appSessionId);
  if (!current()) return refusal();
  if (stopped() || captured.turn.interrupting)
    return deliveryId ? { status: 'cancelled' } : { status: 'busy', retryOn: 'target' };
  if (!settingsApplied)
    return { status: 'unavailable', error: 'Could not apply the target session settings.' };
  const unprepared = await context.prepare?.();
  if (!current()) return refusal();
  if (unprepared) return { status: 'unavailable', error: unprepared };
  if (isBusy(live, d)) return { status: 'busy', retryOn: 'target' };
  const wasStopped = () => stopped() || captured.turn.interrupting;
  return await dispatchTurn(
    (delivery) => context.start(appSessionId, prompt, delivery, deliveryId),
    isCurrent,
    () =>
      current() &&
      !wasStopped() &&
      !captured.turn.interruptingToSend &&
      // A Claude model change waits for the turn this delivery holds, so it must not withdraw it.
      (captured.summary.provider === 'claude' || !d.hasActiveSettingsChanges(appSessionId)),
    deliveryId,
    wasStopped,
  );
}

/** Starts the turn and waits for the runtime to take the prompt, or for the turn to end without it. */
export async function dispatchTurn(
  start: (delivery: ScheduledTurnDelivery) => Promise<void>,
  isCurrent: () => boolean,
  turnIsCurrent: () => boolean,
  deliveryId?: string,
  wasStopped?: () => boolean,
): Promise<AutomationDeliveryReceipt> {
  type DispatchOutcome = 'accepted' | 'stale' | 'failed' | 'stopped' | 'unknown';
  let acknowledge: (outcome: DispatchOutcome) => void = () => undefined;
  let turn: TurnReport | undefined;
  let failure: string | undefined;
  const acknowledgement = new Promise<DispatchOutcome>((resolve) => {
    acknowledge = resolve;
  });
  // Reserve synchronously, then wait for the runtime, not async provider setup.
  const settled = start({
    ...(deliveryId ? { deliveryId } : {}),
    isCurrent: turnIsCurrent,
    ...(wasStopped ? { wasStopped } : {}),
    accepted: (by) => {
      turn = by;
      acknowledge('accepted');
    },
    declined: (reason, error) => {
      failure ??= error;
      acknowledge(reason);
    },
  });
  void settled.then(
    () => {
      acknowledge('unknown');
    },
    () => {
      acknowledge('unknown');
    },
  );
  const outcome = await acknowledgement;
  if (outcome === 'accepted') return { status: 'accepted', settled, turn };
  if (outcome === 'stopped')
    return deliveryId || !isCurrent()
      ? { status: 'cancelled' }
      : { status: 'busy', retryOn: 'target' };
  if (outcome !== 'unknown' && !isCurrent()) return { status: 'cancelled' };
  // The recipient changed under the delivery; it waits for that recipient.
  if (outcome === 'stale') return { status: 'busy', retryOn: 'target' };
  // Retrying a preparation that failed would fail the same way, so it holds.
  if (outcome === 'failed')
    return {
      status: 'unavailable',
      error: 'The chat could not be prepared for this delivery, so nothing was sent to it.',
    };
  const unknown =
    'Delivery was not acknowledged; outcome unknown. Inspect conversation before retrying.';
  return { status: 'unknown', error: failure ? `${failure}\n${unknown}` : unknown };
}

function isBusy(live: LiveSession, d: SessionLifecycleDependencies): boolean {
  return (
    live.turn.streaming ||
    live.compacting === true ||
    live.autoCompacting ||
    live.turn.closeMode !== undefined ||
    live.turn.interrupting ||
    live.turn.interruptingToSend ||
    live.turn.pendingSends.length > 0 ||
    d.hasPendingInteractions(live.summary.appSessionId) ||
    d.hasActiveSettingsChanges(live.summary.appSessionId) ||
    live.summary.phase === 'intake'
  );
}
