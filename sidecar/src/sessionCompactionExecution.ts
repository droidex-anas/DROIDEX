import type { CanvasTurns } from './canvas/canvasTurnContext.js';
import { runCompaction } from './compaction.js';
import { connectorInteractions } from './connectors/chatConnectors.js';
import type { FactoryRuntime, FactorySession } from './DroidRuntime.js';
import type { ServerEvent, SessionSummary } from '@droidex/protocol';
import type { AgentProcessMonitor } from './processes/AgentProcessMonitor.js';
import { droidInteractionHandlers } from './providers/droid/droidInteractions.js';
import { limitToRole } from './providers/droid/droidRoleTools.js';
import {
  DroidProviderSession,
  requireDroidSession,
} from './providers/droid/DroidProviderSession.js';
import type { ProviderInteractions } from './providers/interactions.js';
import { asksFirst } from './providers/session.js';
import type { LiveOperationTarget, SessionContext, UsageOffset } from './SessionContext.js';
import type { LiveSession } from './SessionLifecycle.js';
import type { SessionRegistry } from './SessionRegistry.js';
import { errMsg } from './errors.js';
import { projectToolRole } from './projects/projectSessionTools.js';
import { sessionGuidance } from './sessionGuidance.js';
import type { SessionTimeline } from './SessionTimeline.js';

/** What a compacted chat must still be told. A chat that kept it is not told twice. */
function chatGuidance(chat: SessionSummary, told?: LiveSession['told']): string | undefined {
  return sessionGuidance(
    chat.sessionPurpose,
    told?.appDesignSystem,
    projectToolRole(chat),
    told?.systemPromptAppend,
  );
}

export type CompactionExecutionResult =
  | { kind: 'ready-to-settle' }
  | {
      kind: 'close-and-resume';
      appSessionId: string;
      providerSessionId: string;
      carryover: UsageOffset;
      reloadError: string;
    };

export interface SessionCompactionExecutionDependencies {
  registry: Pick<
    SessionRegistry<LiveSession>,
    'getLive' | 'getCanonicalSummary' | 'hasPersistedSession' | 'replaceProvider' | 'updateSummary'
  >;
  context: Pick<SessionContext, 'refresh' | 'preserveUsage' | 'recordCompaction'>;
  timeline: Pick<SessionTimeline, 'appendCompaction' | 'appendStatus'>;
  runtime: Pick<
    FactoryRuntime,
    | 'loadSession'
    | 'processIdOf'
    | 'isProcessAlive'
    | 'onProcessExit'
    | 'factoryApiKey'
    | 'steer'
    | 'withdrawSteer'
    | 'streamTurn'
    | 'observeNotification'
    | 'interruptTurn'
    | 'stopTurn'
  >;
  agentProcesses: Pick<AgentProcessMonitor, 'track' | 'untrack' | 'adoptDescendantsAsRoots'>;
  canvasTurns: Pick<CanvasTurns, 'endSession'>;
  interactionsFor(ref: { id: string }): ProviderInteractions;
  emitError(error: Omit<Extract<ServerEvent, { type: 'error' }>, 'type'>): void;
  // The replacement provider's runtime can die like the one it replaced.
  observeProviderClosure(liveSession: LiveSession): void;
  rebindProviderProcesses?(liveSession: LiveSession, previous: LiveSession['session']): void;
}

interface SessionCompactionExecutionEffects {
  subscribePrimary(liveSession: LiveSession): void;
  rearmPrimary(liveSession: LiveSession): Promise<void>;
  primaryTarget(liveSession: LiveSession): LiveOperationTarget;
}

export class SessionCompactionExecution {
  private historicalCompactions = 0;

  constructor(
    private readonly dependencies: SessionCompactionExecutionDependencies,
    private readonly effects: SessionCompactionExecutionEffects,
  ) {}

  async compact(
    appSessionId: string,
    customInstructions: string | undefined,
    isAdmitted: () => boolean,
  ): Promise<CompactionExecutionResult> {
    if (!isAdmitted()) return { kind: 'ready-to-settle' };
    const liveSession = this.dependencies.registry.getLive(appSessionId);
    if (liveSession) return this.compactLiveSession(liveSession, customInstructions);
    this.historicalCompactions += 1;
    try {
      await this.compactHistoricalSession(appSessionId, customInstructions, isAdmitted);
    } finally {
      this.historicalCompactions -= 1;
    }
    return { kind: 'ready-to-settle' };
  }

  // A closed chat compacts outside the live registry, so its work is counted here.
  historicalCompactionCount(): number {
    return this.historicalCompactions;
  }

  private async compactLiveSession(
    liveSession: LiveSession,
    customInstructions: string | undefined,
  ): Promise<CompactionExecutionResult> {
    liveSession.createAdmission?.requireProviderChange();
    const appSessionId = liveSession.summary.appSessionId;
    const isCurrent = () => this.effects.primaryTarget(liveSession).isCurrent();
    const preCompactSessionId = liveSession.summary.providerSessionId;
    const carryover: UsageOffset = {
      tokensIn: liveSession.summary.tokensIn,
      tokensOut: liveSession.summary.tokensOut,
    };
    let swapTarget: string | undefined;
    liveSession.compacting = true;
    try {
      const outcome = await runCompaction(
        requireDroidSession(liveSession.session),
        {
          status: (text, compactType) => {
            if (!isCurrent()) return;
            this.dependencies.timeline.appendStatus(appSessionId, text, compactType);
          },
          error: (message) => {
            if (!isCurrent()) return;
            this.dependencies.emitError({
              providerSessionId: liveSession.summary.providerSessionId,
              appSessionId,
              message: `Could not compact session: ${message}`,
              recoverable: true,
            });
          },
          refresh: () => {
            if (!isCurrent()) return Promise.resolve();
            const current = this.dependencies.registry.getLive(appSessionId);
            if (current?.summary.providerSessionId === preCompactSessionId) {
              // In-place compaction: recordCompaction owns the reset so its
              // generation bump keeps in-flight pre-compaction stats polls
              // from re-publishing the old usage over the reset meter.
              this.dependencies.context.recordCompaction(this.effects.primaryTarget(liveSession));
            } else if (current) {
              // The provider was swapped; the new session object already keeps
              // stale polls inert, and replaceProvider owns the counters.
              this.dependencies.registry.updateSummary(
                appSessionId,
                {
                  contextTokens: 0,
                  contextAccuracy: undefined,
                },
                { touchActivity: false },
              );
            }
            return this.dependencies.context.refresh(this.effects.primaryTarget(liveSession));
          },
          reload: async (newSessionId) => {
            if (!isCurrent()) return;
            swapTarget = newSessionId;
            await this.adoptProvider(liveSession, newSessionId, carryover);
          },
        },
        { customInstructions, compactType: 'manual' },
      );
      if (outcome === 'stale' && swapTarget && isCurrent())
        return await this.recoverStaleProvider(liveSession, swapTarget, carryover);
      return { kind: 'ready-to-settle' };
    } finally {
      liveSession.compacting = false;
    }
  }

  private async adoptProvider(
    liveSession: LiveSession,
    providerSessionId: string,
    carryover: UsageOffset,
  ): Promise<void> {
    liveSession.createAdmission?.requireProviderChange();
    const appSessionId = liveSession.summary.appSessionId;
    let provider: DroidProviderSession | undefined;
    const ref = {
      id: appSessionId,
      get autonomy() {
        return provider?.autonomy ?? liveSession.summary.autonomy;
      },
    };
    const oldSession = liveSession.session;
    const target = this.effects.primaryTarget(liveSession);
    const replacement = await this.dependencies.runtime.loadSession(providerSessionId, {
      ...droidInteractionHandlers(
        ref,
        connectorInteractions(this.dependencies.interactionsFor(ref), liveSession.connectors),
      ),
      cwd: liveSession.summary.cwd,
      mcpServers: liveSession.mcpConfigs,
      extraEnv: liveSession.extraEnv,
      systemPromptAppend: chatGuidance(liveSession.summary, liveSession.told),
      droidProfile: liveSession.summary.droidProfile,
    });
    const replacementPid = this.dependencies.runtime.processIdOf(replacement);
    const rawOldPid = oldSession.process?.pid;
    const oldPid = rawOldPid !== replacementPid ? rawOldPid : undefined;
    let installed = false;
    try {
      if (!target.isCurrent()) return;
      if (replacementPid !== undefined)
        this.dependencies.agentProcesses.track(
          appSessionId,
          replacementPid,
          () => this.dependencies.runtime.isProcessAlive(replacement),
          { kind: 'provisional' },
        );
      provider = new DroidProviderSession(
        appSessionId,
        replacement,
        this.dependencies.runtime,
        liveSession.summary.autonomy,
        liveSession.summary.droidProfile,
        asksFirst({
          projectRole: projectToolRole(liveSession.summary),
          botTools: liveSession.summary.botTools,
        }),
      );
      const autonomy = liveSession.summary.autonomy;
      await provider.setAutonomy(autonomy);
      if (!target.isCurrent()) return;
      // A replacement opens with every built-in tool, whatever its role may use.
      await limitToRole(replacement, projectToolRole(liveSession.summary));
      if (!target.isCurrent()) return;
      // Keep the old provider alive and owned until discovery succeeds.
      // Closing it on a failed scan would orphan its unobserved children.
      if (oldPid !== undefined) {
        const adopted = await this.dependencies.agentProcesses.adoptDescendantsAsRoots(
          appSessionId,
          oldPid,
          () => target.isCurrent(),
        );
        if (!target.isCurrent()) return;
        if (!adopted)
          throw new Error('Could not preserve processes before replacing the provider.');
      }
      // The replacement speaks for this chat from here on, so the leases the
      // old provider session could still have served end before it closes.
      liveSession.createAdmission?.requireProviderChange();
      this.dependencies.canvasTurns.endSession(appSessionId);
      await oldSession.close();
      if (!target.isCurrent()) return;
      if (liveSession.summary.autonomy !== autonomy)
        throw new Error('Permissions changed while replacing the session. Retry compaction.');
      if (oldPid !== undefined) this.dependencies.agentProcesses.untrack(oldPid, appSessionId);
      liveSession.session = provider;
      liveSession.droid = replacement;
      installed = true;
      this.dependencies.observeProviderClosure(liveSession);
      this.dependencies.rebindProviderProcesses?.(liveSession, oldSession);
      if (replacementPid !== undefined)
        this.dependencies.agentProcesses.track(appSessionId, replacementPid, () =>
          this.dependencies.runtime.isProcessAlive(replacement),
        );
      this.effects.subscribePrimary(liveSession);
      await this.effects.rearmPrimary(liveSession).catch(ignoreError);
      if (!this.effects.primaryTarget(liveSession).isCurrent()) return;
      liveSession.todoDisabled = undefined;
      this.dependencies.context.preserveUsage(appSessionId, carryover);
      await this.replaceProvider(appSessionId, providerSessionId, carryover);
    } finally {
      if (!installed) {
        try {
          await replacement.close();
          if (replacementPid !== undefined)
            this.dependencies.agentProcesses.untrack(replacementPid, appSessionId);
        } catch (error) {
          // Leave the provisional root owned by the session's kill pass.
          this.dependencies.emitError({
            appSessionId,
            providerSessionId,
            message: `Could not close unused compaction provider: ${errMsg(error)}`,
            recoverable: true,
          });
        }
      }
    }
  }

  private async recoverStaleProvider(
    liveSession: LiveSession,
    providerSessionId: string,
    carryover: UsageOffset,
  ): Promise<CompactionExecutionResult> {
    let reloadError: string;
    try {
      await this.adoptProvider(liveSession, providerSessionId, carryover);
      return { kind: 'ready-to-settle' };
    } catch (error) {
      // Persist the daemon-authoritative id; Manager performs close-and-resume.
      reloadError = errMsg(error);
    }
    if (!this.effects.primaryTarget(liveSession).isCurrent()) return { kind: 'ready-to-settle' };
    const appSessionId = liveSession.summary.appSessionId;
    try {
      await this.replaceProvider(appSessionId, providerSessionId, carryover);
    } catch (error) {
      this.dependencies.emitError({
        providerSessionId,
        appSessionId,
        message: `Could not persist compacted session identity: ${errMsg(error)}`,
        recoverable: true,
      });
      throw error;
    }
    return {
      kind: 'close-and-resume',
      appSessionId,
      providerSessionId,
      carryover,
      reloadError,
    };
  }

  private async compactHistoricalSession(
    requestedAppSessionId: string,
    customInstructions: string | undefined,
    isAdmitted: () => boolean,
  ): Promise<void> {
    const historical = this.dependencies.registry.getCanonicalSummary(requestedAppSessionId);
    const appSessionId = historical?.appSessionId ?? requestedAppSessionId;
    const oldProviderSessionId = historical?.providerSessionId ?? requestedAppSessionId;
    const isCurrent = (): boolean =>
      isAdmitted() &&
      !this.dependencies.registry.getLive(appSessionId) &&
      (!historical ||
        this.dependencies.registry.getCanonicalSummary(appSessionId)?.providerSessionId ===
          oldProviderSessionId);
    let session: FactorySession | undefined;
    try {
      if (!historical && this.dependencies.registry.hasPersistedSession(requestedAppSessionId)) {
        throw new Error(
          "This chat's provider conversation is missing or incomplete, so it cannot be compacted safely. " +
            'Start a new chat; for an existing canvas, choose New chat with this canvas.',
        );
      }
      session = await this.dependencies.runtime.loadSession(oldProviderSessionId, {
        droidProfile: historical?.droidProfile,
        ...(historical && { systemPromptAppend: chatGuidance(historical) }),
      });
      if (!isCurrent()) return;
      const result: unknown = await session.compactSession(
        customInstructions ? { customInstructions } : {},
      );
      if (!isCurrent()) return;
      const providerSessionId =
        result !== null &&
        typeof result === 'object' &&
        'newSessionId' in result &&
        typeof result.newSessionId === 'string' &&
        result.newSessionId
          ? result.newSessionId
          : oldProviderSessionId;
      if (providerSessionId !== oldProviderSessionId && historical)
        await this.persistHistoricalProvider(appSessionId, providerSessionId);
    } catch (error) {
      if (!isCurrent()) return;
      this.dependencies.emitError({
        providerSessionId: oldProviderSessionId,
        appSessionId,
        message: `Could not compact session: ${errMsg(error)}`,
        recoverable: true,
      });
    } finally {
      if (session) await session.close().catch(ignoreError);
    }
  }

  private async persistHistoricalProvider(
    appSessionId: string,
    providerSessionId: string,
  ): Promise<void> {
    try {
      await this.dependencies.registry.replaceProvider(appSessionId, providerSessionId);
    } catch (error) {
      this.dependencies.emitError({
        providerSessionId,
        appSessionId,
        message: `Could not persist compacted session identity: ${errMsg(error)}`,
      });
    }
  }

  private async replaceProvider(
    appSessionId: string,
    providerSessionId: string,
    carryover: UsageOffset,
  ): Promise<void> {
    const updated = await this.dependencies.registry.replaceProvider(
      appSessionId,
      providerSessionId,
      {
        tokensIn: carryover.tokensIn,
        tokensOut: carryover.tokensOut,
        contextTokens: 0,
      },
    );
    if (!updated) {
      throw new Error(`Session ${appSessionId} disappeared before its provider could be replaced.`);
    }
  }
}

const ignoreError = (): void => undefined;
