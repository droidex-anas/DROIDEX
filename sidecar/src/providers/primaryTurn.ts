import { isDesignPrompt } from '../browser/designPromptPacks.js';
import type { ServerEvent, SessionSummary, ProviderMention } from '@droidex/protocol';
import { withMissingConnectors } from '../connectors/chatConnectors.js';
import type { NormalizedEvent } from '../normalize.js';
import type { LiveOperationTarget, SessionContext } from '../SessionContext.js';
import type { SessionEventFlow } from '../SessionEventFlow.js';
import { errMsg, isUserCancellation } from '../errors.js';

import type { LiveSession } from '../SessionLifecycle.js';
import type { ResolvedTurnAttachment } from '../library/LibraryService.js';
import type { ScheduledTurnDelivery } from '../sessionAutomationDelivery.js';
import { isReportedStreamingTranscriptError, type SessionTimeline } from '../SessionTimeline.js';
import { projectToolRole } from '../projects/projectSessionTools.js';
import { isToolLimited } from './droid/droidRoleTools.js';
import { UsageLimitError, usageLimitDetails } from './usageLimit.js';

export interface PrimaryTurnDependencies {
  eventFlow: Pick<SessionEventFlow, 'beginTurn' | 'apply'>;
  context: Pick<SessionContext, 'beginTurn' | 'startPolling' | 'stopPolling' | 'refresh'>;
  timeline: Pick<
    SessionTimeline,
    'recordPrompt' | 'announcePrompt' | 'settleStreaming' | 'appendStatus' | 'appendError'
  > &
    Partial<Pick<SessionTimeline, 'canRecordDelivery' | 'recordDeliveryAccepted'>>;
  // Absent for a provider without Droid's context accounting.
  contextTarget: (liveSession: LiveSession) => LiveOperationTarget | undefined;
  isCurrent: (liveSession: LiveSession) => boolean;
  // False when the policy could not be applied, which cancels a scheduled
  // delivery rather than sending it into a session configured for something else.
  applyDesignToolPolicy: (liveSession: LiveSession, design: boolean) => Promise<boolean>;
  updateSummary: (appSessionId: string, patch: Partial<SessionSummary>) => void;
  emitError: (error: Omit<Extract<ServerEvent, { type: 'error' }>, 'type'>) => void;
}

export interface PrimaryTurnRequest {
  prompt: string;
  refuseTurn: () => boolean;
  onTurnStart?: (id: string) => void;
  autoFix?: boolean;
  mentions?: ProviderMention[];
  attachments?: readonly ResolvedTurnAttachment[];
  delivery?: ScheduledTurnDelivery;
  // Set when the app, not the user, started this turn, or an answer the chat
  // shows on its question's row did. The prompt is never drawn as a bubble; the
  // notice, when given, is the quiet status row the transcript gets instead.
  appStarted?: { notice?: string };
  // Set for a prompt the chat has not drawn as a row: one nobody typed (a
  // scheduled delivery, a message from another chat), or a steer that runs as
  // a turn of its own, which the chat showed only as pending. The turn adds
  // the row itself.
  announce?: true;
  // Retained when a refused steer starts its own turn so its pending row can reconcile.
  steerId?: string;
  // Written on the user prompt row before provider dispatch so receipts reconcile by id.
  deliveryId?: string;
  // A message from another chat stops here once its sender may no longer send
  // it, even after the transcript row is written.
  stillAllowed?: () => boolean;
}

export async function runPrimaryTurn(
  d: PrimaryTurnDependencies,
  liveSession: LiveSession,
  request: PrimaryTurnRequest,
): Promise<void> {
  const { prompt, mentions, delivery, appStarted, announce, steerId, stillAllowed } = request;
  const deliveryId = request.deliveryId ?? delivery?.deliveryId;
  const appSessionId = liveSession.summary.appSessionId;
  const providerSession = liveSession.session;
  const ownership = liveSession.turn.typedTurn;
  const isCurrent = () =>
    d.isCurrent(liveSession) &&
    liveSession.session === providerSession &&
    (stillAllowed?.() ?? true);
  // A Stop that lands before the provider has a turn to interrupt. A Send now
  // in the same window is left alone: its prompt is queued behind this one,
  // and the agent needs this one to make sense of it.
  const stoppedBeforeStart = () =>
    liveSession.turn.interrupting || (delivery?.wasStopped?.() ?? false);
  let delegatedTurn = liveSession.turn.delegatedTurn;
  const context = turnContext(d, d.contextTarget(liveSession));
  const decline = (reason: 'failed' | 'stale' | 'stopped') => {
    if (ownership) ownership.refused = true;
    delivery?.declined(reason);
  };
  if (!isCurrent()) {
    decline('stale');
    return;
  }
  if (delivery && stoppedBeforeStart()) {
    decline('stopped');
    return;
  }
  // A scheduled delivery that cannot go ahead must leave no trace, and
  // recordPrompt below writes to the durable transcript. So its preflight runs
  // before the turn is opened; an interactive turn keeps its existing order.
  // The policy sets the whole list of removed tools, so on a role limited by one
  // it would give the built-in tools back.
  const applyToolPolicy = () =>
    isToolLimited(projectToolRole(liveSession.summary))
      ? Promise.resolve(true)
      : d.applyDesignToolPolicy(liveSession, isDesignPrompt(prompt));
  const preflight = delivery ? await applyToolPolicy() : undefined;
  if (delivery && stoppedBeforeStart()) {
    decline('stopped');
    return;
  }
  if (delivery && (!isCurrent() || !preflight || !delivery.isCurrent())) {
    decline(isCurrent() && delivery.isCurrent() ? 'failed' : 'stale');
    return;
  }
  if (delivery && request.refuseTurn()) return;
  // A provider-started turn is running: the delivery goes back to its project
  // and comes again, rather than holding the project's claim while it waits.
  // Checked before the prompt row is written, so a retry never writes it twice.
  if (delivery && (providerSession.isClosed || liveSession.turn.delegatedTurnSettled)) {
    decline('stale');
    return;
  }
  // Receipted deliveries must persist their deliveryId durably before dispatch;
  // a chat with nowhere to record one (such as an ordinary Droid chat) fails closed.
  if (
    deliveryId &&
    (appStarted ||
      !prompt ||
      (d.timeline.canRecordDelivery && !d.timeline.canRecordDelivery(appSessionId)))
  ) {
    decline('failed');
    return;
  }
  d.eventFlow.beginTurn(appSessionId, appSessionId);
  if (appStarted) {
    if (appStarted.notice) d.timeline.appendStatus(appSessionId, appStarted.notice);
  } else {
    const writing = announce
      ? d.timeline.announcePrompt(appSessionId, prompt, false, steerId, deliveryId)
      : d.timeline.recordPrompt(appSessionId, prompt, false, deliveryId);
    if (deliveryId) {
      if (!writing) {
        decline('failed');
        return;
      }
      try {
        await writing;
      } catch {
        decline(stoppedBeforeStart() ? 'stopped' : 'failed');
        return;
      }
    } else if (writing) {
      await writing;
    }
  }
  const canDispatch = (signal?: AbortSignal) => {
    const stopped = stoppedBeforeStart();
    if (
      signal?.aborted ||
      providerSession.isClosed ||
      !isCurrent() ||
      stopped ||
      (delivery && !delivery.isCurrent())
    ) {
      settleWrittenDelivery(delivery, stopped, Boolean(request.autoFix), Boolean(deliveryId));
      if (ownership) ownership.refused = true;
      return false;
    }
    return !request.refuseTurn();
  };
  if (!canDispatch()) return;
  d.context.beginTurn(appSessionId);
  context.startPolling();
  let deliveryAccepted = false;
  const acceptDelivery = async () => {
    if (deliveryAccepted) return;
    deliveryAccepted = true;
    if (deliveryId && d.timeline.recordDeliveryAccepted) {
      const writing = d.timeline.recordDeliveryAccepted(appSessionId, deliveryId);
      if (writing) {
        try {
          await writing;
        } catch {
          // The runtime already accepted the prompt; acknowledge without aborting the turn.
        }
      }
    }
    delivery?.accepted();
  };
  let turnError: unknown;
  let reportedError = false;
  let reportedUsageLimit = false;
  try {
    if (!delivery) await applyToolPolicy();
    // A delivery never waits holding its project's claim, since the turn the
    // provider just started may need the project's answer. It comes again
    // instead; its row, written as that turn began, may then show twice.
    if (delivery && liveSession.turn.delegatedTurnSettled) {
      decline('stale');
      context.stopPolling();
      return;
    }
    // A typed prompt keeps its row and queue reservation, and waits for that
    // turn's final rows before sending.
    let started = false;
    const streamExit = { refused: false, early: false };
    for (;;) {
      if (!canDispatch()) {
        context.stopPolling();
        return;
      }
      const reservation = liveSession.turn.delegatedTurnSettled;
      if (reservation) {
        await reservation;
        continue;
      }
      if (!liveSession.turn.isCurrentDelegated(delegatedTurn))
        d.updateSummary(appSessionId, {
          phase: liveSession.summary.sessionPurpose === 'mission-control' ? 'planning' : 'running',
        });
      delegatedTurn = liveSession.turn.delegatedTurn;
      if (!started) request.onTurnStart?.(appSessionId);
      started = true;
      if (ownership) ownership.autoFix = request.autoFix;
      // A provider-started turn can also arrive during native settings writes.
      const attempt = { retry: false };
      for await (const normalized of providerSession.stream(
        prompt,
        mentions,
        request.autoFix,
        (signal) => {
          if (!canDispatch(signal)) {
            streamExit.refused = true;
            return false;
          }
          if (!liveSession.turn.delegatedTurnSettled) {
            delegatedTurn = liveSession.turn.delegatedTurn;
            if (ownership) ownership.autoFix = request.autoFix;
            return true;
          }
          if (delivery) {
            streamExit.refused = true;
            decline('stale');
          } else {
            attempt.retry = true;
          }
          return false;
        },
        request.attachments,
      )) {
        // Only provider-backed events prove the runtime accepted the prompt;
        // local adapter status notices before native output must not. Droid can
        // also hand a prompt back with an error and a result, so a receipted
        // one waits for Droid to say it took the prompt.
        const accepted =
          deliveryId && providerSession.provider === 'droid'
            ? normalized.promptTaken
            : isProviderAck(normalized);
        if (accepted) await acceptDelivery();
        if (!isCurrent()) {
          streamExit.early = true;
          break;
        }
        // Codex can end this turn and start one of its own in the same batch.
        // Once any turn has begun since this one, this turn's end is stale: the
        // source is that turn's, and whoever finishes last closes it.
        if (normalized.done && !liveSession.turn.isCurrentDelegated(delegatedTurn)) continue;
        liveSession.turn.recordReportEvent(ownership, normalized);
        const event = withMissingConnectors(normalized, liveSession.connectors);
        d.eventFlow.apply(appSessionId, appSessionId, 'primary', event);
        if (normalized.transcript?.kind === 'error') {
          reportedError = true;
          reportedUsageLimit ||= normalized.transcript.errorKind === 'usage_limit';
        }
      }
      if (!attempt.retry) break;
    }
    if (ownership?.refused || streamExit.refused || streamExit.early || !isCurrent()) {
      context.stopPolling();
      return;
    }
    // Receipted deliveries require an explicit provider-backed acknowledgement;
    // non-receipted streams that finish without events still ran to completion.
    if (!deliveryId) await acceptDelivery();
  } catch (err) {
    turnError = err;
  } finally {
    if (ownership) ownership.autoFix = false;
  }
  try {
    // Deliver any buffered streaming tail before the turn reads as settled.
    if (isCurrent()) await d.timeline.settleStreaming(appSessionId, appSessionId);
  } catch (err) {
    turnError ??= err;
  } finally {
    context.stopPolling();
  }
  if (!isCurrent()) return;
  // A newer provider-started turn owns the outcome, but a refusal from either
  // turn must hold the chat, even when their replies overlapped.
  const superseded = !liveSession.turn.isCurrentDelegated(delegatedTurn);
  if (turnError) {
    if (!superseded || turnError instanceof UsageLimitError) {
      const error = settleTurnFailure(d, liveSession, turnError, reportedError, reportedUsageLimit);
      if (ownership && error) ownership.reportError = error;
    }
  }
  // An answered turn is the only evidence that a limit has lifted; a stopped
  // one proves nothing.
  else if (
    !superseded &&
    liveSession.summary.usageLimit &&
    !liveSession.turn.interrupting &&
    !liveSession.turn.interruptingToSend
  )
    d.updateSummary(appSessionId, { usageLimit: undefined });
  // Not awaited: Droid can take long to answer, and the chat would read as
  // busy meanwhile, holding back what is queued for it. A newer turn's
  // refresh supersedes this one (SessionContext).
  void context.refresh();
}

// A bare status row can be emitted locally by an adapter (such as Claude's
// permission notice) before the provider acknowledges the prompt.
function isProviderAck(event: NormalizedEvent): boolean {
  if (event.done) return true;
  if (event.transcript && event.transcript.kind !== 'status') return true;
  return (
    event.tokens !== undefined ||
    event.progress !== undefined ||
    event.missionState !== undefined ||
    event.missionChild !== undefined ||
    event.childSession !== undefined ||
    event.harnessModelSwitch !== undefined ||
    event.sessionTitle !== undefined ||
    event.failedMcpServers !== undefined ||
    event.features !== undefined
  );
}

/* A delivery whose prompt row is already written cannot be sent again without
   writing it twice. A receipted delivery declines as stopped so callers cancel
   without reporting acceptance or busy; an ordinary scheduled delivery drops on
   Stop as Stop drops the chat's queue; anything else hands it back. */
function settleWrittenDelivery(
  delivery: ScheduledTurnDelivery | undefined,
  stopped: boolean,
  autoFix: boolean,
  hasDeliveryId: boolean,
) {
  if (stopped) {
    if (hasDeliveryId) delivery?.declined('stopped');
    else if (!autoFix) delivery?.accepted();
    else delivery?.declined('stale');
  } else {
    delivery?.declined('stale');
  }
}

function settleTurnFailure(
  d: PrimaryTurnDependencies,
  liveSession: LiveSession,
  error: unknown,
  reportedError: boolean,
  reportedUsageLimit: boolean,
): string | undefined {
  const appSessionId = liveSession.summary.appSessionId;
  if (liveSession.turn.interruptingToSend && isUserCancellation(error)) {
    d.timeline.appendStatus(appSessionId, 'Turn stopped to send now.');
    return;
  }
  if (liveSession.turn.interrupting && isUserCancellation(error)) {
    // Stop already set the paused phase; its cancellation is not a failure.
    d.updateSummary(appSessionId, { phase: 'paused' });
    return;
  }
  let reportError: string | undefined;
  if (!isReportedStreamingTranscriptError(error)) {
    const message = errMsg(error);
    const usageLimit = usageLimitDetails(error);
    if (!reportedError || (usageLimit.errorKind && !reportedUsageLimit)) {
      d.timeline.appendError(appSessionId, message, usageLimit);
      reportError = message;
    }
    d.emitError({ appSessionId, message });
  }
  d.updateSummary(appSessionId, failedTurnSummary(error));
  return reportError;
}

// The limit is set only by a refusal. A failure of any other kind says nothing
// about it, so a hold already set stays until a turn gets an answer.
export function failedTurnSummary(error: unknown): Pick<SessionSummary, 'phase' | 'usageLimit'> {
  return {
    phase: 'failed',
    ...(error instanceof UsageLimitError ? { usageLimit: error.limit } : {}),
  };
}

interface TurnContext {
  startPolling(): void;
  stopPolling(): void;
  refresh(): Promise<void>;
}

// Context accounting is Droid's own. A session on any other provider has no
// target, and the turn runs with every context call inert instead of carrying
// the provider question through its body.
function turnContext(
  d: PrimaryTurnDependencies,
  target: LiveOperationTarget | undefined,
): TurnContext {
  if (!target)
    return {
      startPolling: () => undefined,
      stopPolling: () => undefined,
      refresh: () => Promise.resolve(),
    };
  return {
    startPolling: () => {
      d.context.startPolling(target);
    },
    stopPolling: () => {
      d.context.stopPolling(target);
    },
    refresh: () => d.context.refresh(target),
  };
}
