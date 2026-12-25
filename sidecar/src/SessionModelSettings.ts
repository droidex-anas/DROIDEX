import { factoryReasoningEffort, type FactoryRuntime } from './DroidRuntime.js';
import { droidHome } from './droidProfiles.js';
import { readFactoryDefaults } from './history.js';
import { requireAltDroidModel } from './providers/droid/droidModels.js';
import type { LiveSession } from './SessionLifecycle.js';
import type { SessionRegistry } from './SessionRegistry.js';
import type { HarnessModelSwitch } from './normalize.js';
import {
  HARNESSES,
  type ClientCommand,
  type ConfigurableSessionRole,
  type FactoryDefaultSettings,
  type ModelInfo,
  type ModelSwitch,
  type ReasoningEffort,
  type ServerEvent,
  type SessionSummary,
  type ProviderKind,
} from '@droidex/protocol';
import { errMsg } from './errors.js';
import { defaultsModeForSummary, modelDefaultForMode } from './modeDefaults.js';
import { hasExtendedContext } from './providers/claude/claudeContextWindow.js';
import {
  CONTEXT_WINDOW_UNSUPPORTED,
  harnessesWithModels,
  ULTRACODE_UNSUPPORTED,
} from './providers/harnessNames.js';
import { DEFAULT_PROVIDER } from './providers/providerKind.js';
import { writeProviderSessionSettings } from './providers/providerSessionSettings.js';
import type { ProviderModelSettings } from './providers/session.js';

type AgentSettings = Partial<Record<ConfigurableSessionRole, ProviderModelSettings>>;
type SettingsError = Omit<Extract<ServerEvent, { type: 'error' }>, 'type'>;

interface Dependencies {
  registry: SessionRegistry<LiveSession>;
  runtime: FactoryRuntime;
  getFactoryDefaults: () => Promise<FactoryDefaultSettings>;
  providerDefaultModelId: (provider: ProviderKind) => string | undefined;
  // A model as its harness lists it, when the catalog already knows it.
  knownModel: (provider: ProviderKind, modelId: string) => ModelInfo | undefined;
  maxContextTokensForModel: (modelId?: string) => number | undefined;
  isShutdownStarted: () => boolean;
  validateModelSettings?: (
    summary: SessionSummary,
    settings: ProviderModelSettings,
  ) => Promise<void>;
  refreshPrimary: (live: LiveSession, modelChanged: boolean) => Promise<void>;
  onPrimaryModelChanged: (summary: SessionSummary, modelSwitch: ModelSwitch) => Promise<void>;
  onSettled: (appSessionId: string) => void;
  emitError: (error: SettingsError) => void;
}

interface MutationQueue {
  tail: Promise<unknown>;
  generation: number;
}

// Both bridge commands, and replay before send, share one ordered settings owner.
function needsRestartForEffort(live: LiveSession, { reasoningEffort }: ProviderModelSettings) {
  return (
    live.session.effortNeedsRestart === true &&
    reasoningEffort !== undefined &&
    (reasoningEffort ?? undefined) !== live.summary.reasoningEffort
  );
}

export class SessionModelSettings {
  private readonly pending = new Map<string, AgentSettings>();
  private readonly queues = new Map<string, MutationQueue>();

  constructor(private readonly d: Dependencies) {}

  hasPending(appSessionId: string): boolean {
    return this.pending.has(appSessionId) || this.queues.has(appSessionId);
  }

  /**
   * A write is in flight right now. Narrower than `hasPending`, which also
   * counts settings remembered for a session that is not open: those are
   * applied by the next send, so they must not read as busy to one.
   */
  hasActiveMutations(appSessionId: string): boolean {
    return this.queues.has(appSessionId);
  }

  async waitForMutations(appSessionId: string): Promise<void> {
    let queue = this.queues.get(appSessionId);
    while (queue) {
      // The command owns reporting rejection; resume uses the last accepted choice.
      await queue.tail.catch(() => undefined);
      queue = this.queues.get(appSessionId);
    }
  }

  forget(appSessionId: string): void {
    this.pending.delete(appSessionId);
    const queue = this.queues.get(appSessionId);
    if (queue) queue.generation += 1;
  }

  project(summary: SessionSummary): SessionSummary {
    for (const [agent, settings] of Object.entries(this.pending.get(summary.appSessionId) ?? {})) {
      Object.assign(
        summary,
        this.summaryPatch(agent as ConfigurableSessionRole, settings, summary.provider),
      );
    }
    return summary;
  }

  async updateAgent(cmd: Extract<ClientCommand, { type: 'settings.agent.update' }>): Promise<void> {
    if (!cmd.appSessionId) return;
    try {
      await this.update(cmd.appSessionId, cmd.agent, cmd);
    } catch (error) {
      this.d.emitError({
        appSessionId: cmd.appSessionId,
        message: `Could not update agent settings: ${errMsg(error)}`,
      });
    }
  }

  /** Resolves false when the change was dropped because its session closed or was replaced. */
  update(
    requestedId: string,
    agent: ConfigurableSessionRole,
    settings: ProviderModelSettings,
  ): Promise<boolean> {
    if (
      settings.modelId === undefined &&
      settings.reasoningEffort === undefined &&
      settings.ultracode === undefined &&
      settings.fastMode === undefined &&
      settings.contextWindowTokens === undefined
    )
      return Promise.resolve(true);
    return this.serialize(
      requestedId,
      async (appSessionId, live, isCurrent) => {
        if (agent === 'primary' && live?.summary.provider === 'claude') {
          await live.turn.turnPromise?.catch(() => undefined);
          await live.turn.delegatedTurnSettled;
        }
        if (!isCurrent()) return false;
        const summary = this.d.registry.getCanonicalSummary(appSessionId);
        if (agent !== 'primary' && summary && summary.sessionPurpose !== 'mission-control') {
          this.d.emitError({
            code: 'agent.settings_unsupported',
            appSessionId,
            message: 'Worker and validator model settings only apply to Mission Control sessions.',
          });
          return true;
        }
        if (!summary) {
          this.remember(appSessionId, agent, settings);
          return true;
        }
        if (
          settings.fastMode !== undefined &&
          (agent !== 'primary' || !HARNESSES[summary.provider].models.fastMode)
        )
          throw new Error(
            `Fast mode is supported only for top-level ${harnessesWithModels('fastMode')} sessions.`,
          );
        if (
          settings.ultracode !== undefined &&
          (!HARNESSES[summary.provider].models.ultracode || agent !== 'primary')
        )
          throw new Error(ULTRACODE_UNSUPPORTED);
        if (
          settings.contextWindowTokens !== undefined &&
          (!HARNESSES[summary.provider].models.contextWindow || agent !== 'primary')
        )
          throw new Error(CONTEXT_WINDOW_UNSUPPORTED);
        const changes = this.acceptedChanges(summary, settings);
        if (Object.keys(changes).length === 0) return true;
        const selected = mergeSettings(this.pending.get(appSessionId)?.[agent], changes);
        const runtimeSettings = await this.runtimeSettings(summary, agent, selected);
        if (!isCurrent()) return false;
        await this.d.validateModelSettings?.(summary, {
          modelId: summary.modelId,
          contextWindowTokens: summary.contextWindowTokens,
          ...runtimeSettings,
        });
        if (!isCurrent()) return false;
        const windowChanged =
          selected.contextWindowTokens !== undefined &&
          selected.contextWindowTokens !== summary.contextWindowTokens;
        const restart =
          live !== undefined &&
          (windowChanged ||
            needsRestartForEffort(live, selected) ||
            live.restartBeforeNextTurn === true);
        const selection = summary.provider === DEFAULT_PROVIDER ? runtimeSettings : selected;
        const next = { ...summary, ...this.summaryPatch(agent, selection, summary.provider) };
        // From the model the chat runs now: the harness may have moved it
        // while this change was being prepared.
        const current = this.d.registry.getCanonicalSummary(appSessionId) ?? summary;
        const change = await this.primaryModelChange(current, next, agent, changes);
        if (!isCurrent()) return false;
        if (!restart) await this.applyProvider(summary, live, agent, runtimeSettings, isCurrent);
        // A scheduled prompt runs on this runtime before any restart, so it takes the
        // new model now. An id at 200K runs there whatever window it was launched with.
        else if (selected.modelId !== undefined && next.contextWindowTokens === 200_000)
          await live.session.setModel({ ...runtimeSettings, contextWindowTokens: 200_000 });
        if (!isCurrent()) return false;
        await this.persistAccepted(summary, live, agent, selection);
        if (!isCurrent()) return false;
        if (restart) live.restartBeforeNextTurn = true;
        if (agent !== 'primary') return true;
        // Only a model change earns a row; a new effort shows on the chip.
        if (change) await this.d.onPrimaryModelChanged(next, change);
        if (!isCurrent()) return false;
        if (live)
          await this.d.refreshPrimary(
            live,
            selected.modelId !== undefined || selected.contextWindowTokens !== undefined,
          );
        return true;
      },
      false,
    );
  }

  // The harness already runs the model it moved the chat to, so the chat
  // follows at once rather than queueing behind user writes, and nothing is
  // sent back to the provider.
  adoptHarnessModel(appSessionId: string, harnessSwitch: HarnessModelSwitch): void {
    const live = this.d.registry.getLive(appSessionId);
    if (!live || live.summary.modelId === harnessSwitch.to) return;
    const { from, to, cause } = harnessSwitch;
    const provider = live.summary.provider;
    const settings = this.acceptedChanges(live.summary, {
      modelId: to,
      ...effortAfterSwitch(
        harnessSwitch.reasoningEffort,
        live.summary.reasoningEffort,
        this.d.knownModel(provider, to),
      ),
    });
    // The runtime still holds the window the new model cannot run.
    if (settings.contextWindowTokens !== undefined) live.restartBeforeNextTurn = true;
    this.d.registry.updateSummary(appSessionId, this.summaryPatch('primary', settings, provider));
    // The divider is recorded and the context limit re-armed for the new model
    // before the settings file is written, which can throw.
    void Promise.all([
      this.d.onPrimaryModelChanged(live.summary, { from, to, cause }),
      this.d.refreshPrimary(live, true),
    ]).catch((error: unknown) => {
      this.d.emitError({
        appSessionId,
        message: `Could not apply the model switch: ${errMsg(error)}`,
      });
    });
    if (provider !== DEFAULT_PROVIDER) writeProviderSessionSettings(appSessionId, settings);
  }

  applyPending(requestedId: string): Promise<boolean> {
    return this.serialize(
      requestedId,
      async (appSessionId, live, isCurrent) => {
        const pending = this.pending.get(appSessionId);
        if (!live || !pending) return true;
        try {
          const patch: Partial<SessionSummary> = {};
          for (const [agent, settings] of Object.entries(pending)) {
            const role = agent as ConfigurableSessionRole;
            const resolved = await this.runtimeSettings(live.summary, role, settings);
            if (!isCurrent()) return false;
            if (needsRestartForEffort(live, settings)) live.restartBeforeNextTurn = true;
            if (!live.restartBeforeNextTurn) await this.applyLive(live, role, resolved);
            if (!isCurrent()) return false;
            const selection = live.summary.provider === DEFAULT_PROVIDER ? resolved : settings;
            Object.assign(patch, this.summaryPatch(role, selection, live.summary.provider));
          }
          if (live.summary.provider !== DEFAULT_PROVIDER && pending.primary)
            writeProviderSessionSettings(appSessionId, pending.primary);
          this.pending.delete(appSessionId);
          try {
            this.d.registry.updateSummary(appSessionId, patch);
          } catch (error) {
            this.pending.set(appSessionId, pending);
            throw error;
          }
          if (pending.primary?.modelId !== undefined) await this.d.refreshPrimary(live, true);
          return isCurrent();
        } catch (error) {
          if (isCurrent())
            this.d.emitError({
              appSessionId,
              message: `Could not apply selected model before send: ${errMsg(error)}`,
            });
          return false;
        }
      },
      false,
    );
  }

  private async applyProvider(
    summary: SessionSummary,
    live: LiveSession | undefined,
    agent: ConfigurableSessionRole,
    settings: ProviderModelSettings,
    isCurrent: () => boolean,
  ): Promise<void> {
    if (live) {
      await this.applyLive(live, agent, settings);
      return;
    }
    if (summary.provider !== DEFAULT_PROVIDER) return;
    const session = await this.d.runtime.loadSession(
      summary.providerSessionId ?? summary.appSessionId,
      { droidProfile: summary.droidProfile },
    );
    try {
      if (!isCurrent()) return;
      if (summary.droidProfile && settings.modelId)
        requireAltDroidModel(session, settings.modelId, summary.droidProfile);
      await session.updateSettings(createSessionSettingsForAgent(agent, settings));
    } finally {
      await session.close();
    }
  }

  private async primaryModelChange(
    previous: SessionSummary,
    next: SessionSummary,
    agent: ConfigurableSessionRole,
    settings: ProviderModelSettings,
  ): Promise<{ from: string; to: string } | undefined> {
    if (agent !== 'primary' || settings.modelId === undefined) return;
    const [from, to] = await Promise.all([
      this.effectiveModelId(previous),
      this.effectiveModelId(next),
    ]);
    if (from && to && from !== to) return { from, to };
  }

  private async persistAccepted(
    summary: SessionSummary,
    live: LiveSession | undefined,
    agent: ConfigurableSessionRole,
    settings: ProviderModelSettings,
  ): Promise<void> {
    const appSessionId = summary.appSessionId;
    // Droid's daemon owns its adjacent settings. Other providers need our
    // file as well as the registry row, so a file-only rebuild keeps the choice.
    if (agent === 'primary' && summary.provider !== DEFAULT_PROVIDER)
      writeProviderSessionSettings(appSessionId, settings);
    const previousPending = this.pending.get(appSessionId);
    if (live) {
      const remaining = Object.fromEntries(
        Object.entries(previousPending ?? {}).filter(([role]) => role !== agent),
      );
      if (Object.keys(remaining).length > 0) this.pending.set(appSessionId, remaining);
      else this.pending.delete(appSessionId);
    } else this.remember(appSessionId, agent, settings);
    try {
      const patch = this.summaryPatch(agent, settings, summary.provider);
      if (live) this.d.registry.updateSummary(appSessionId, patch);
      else await this.d.registry.updateStoredSummary(appSessionId, patch);
    } catch (error) {
      if (previousPending) this.pending.set(appSessionId, previousPending);
      else this.pending.delete(appSessionId);
      throw error;
    }
  }

  private serialize<T>(
    requestedId: string,
    apply: (
      appSessionId: string,
      live: LiveSession | undefined,
      isCurrent: () => boolean,
    ) => Promise<T>,
    staleResult: T,
  ): Promise<T> {
    const live = this.d.registry.getLive(requestedId);
    const summary = live?.summary ?? this.d.registry.getCanonicalSummary(requestedId);
    const appSessionId = summary?.appSessionId ?? requestedId;
    const session = live?.session;
    const queue = this.queues.get(appSessionId) ?? { tail: Promise.resolve(), generation: 0 };
    const generation = queue.generation;
    const isCurrent = () =>
      !this.d.isShutdownStarted() &&
      queue.generation === generation &&
      this.d.registry.getLive(appSessionId) === live &&
      (!live || (live.session === session && live.turn.closeMode === undefined)) &&
      (live !== undefined ||
        this.d.registry.getCanonicalSummary(appSessionId)?.providerSessionId ===
          summary?.providerSessionId);
    const next = queue.tail
      .catch(() => undefined)
      .then(async () => {
        if (!isCurrent()) return staleResult;
        try {
          return await apply(appSessionId, live, isCurrent);
        } catch (error) {
          if (!isCurrent()) return staleResult;
          throw error;
        }
      });
    queue.tail = next;
    this.queues.set(appSessionId, queue);
    return next.finally(() => {
      if (queue.tail === next) {
        this.queues.delete(appSessionId);
        this.d.onSettled(appSessionId);
      }
    });
  }

  // A Claude chat saves the exact version it moves to and keeps its window, or the
  // one an old `[1m]` id names. A version that cannot run that window brings 200K,
  // so it is never refused over a window picked for another model.
  private acceptedChanges(
    summary: SessionSummary,
    settings: ProviderModelSettings,
  ): ProviderModelSettings {
    const { modelId } = settings;
    const model =
      summary.provider === 'claude' && modelId ? this.d.knownModel('claude', modelId) : undefined;
    if (!modelId || !model) return withoutCurrentPreferences(settings, summary);
    const window =
      summary.contextWindowTokens ?? (hasExtendedContext(modelId) ? 1_000_000 : undefined);
    const tooLarge = window !== undefined && window > (model.maxContextTokens ?? window);
    const contextWindowTokens = settings.contextWindowTokens ?? (tooLarge ? 200_000 : window);
    return withoutCurrentPreferences(
      { ...settings, modelId: model.id, contextWindowTokens },
      summary,
    );
  }

  private remember(
    appSessionId: string,
    agent: ConfigurableSessionRole,
    settings: ProviderModelSettings,
  ): void {
    const agents = { ...this.pending.get(appSessionId) };
    agents[agent] = mergeSettings(agents[agent], settings);
    this.pending.set(appSessionId, agents);
  }

  private async runtimeSettings(
    summary: SessionSummary,
    agent: ConfigurableSessionRole,
    settings: ProviderModelSettings,
  ): Promise<ProviderModelSettings> {
    if (settings.modelId !== null) return settings;
    if (summary.provider !== DEFAULT_PROVIDER) {
      return { ...settings, modelId: this.d.providerDefaultModelId(summary.provider) ?? null };
    }
    const defaults = summary.droidProfile
      ? readFactoryDefaults(droidHome(summary.droidProfile))
      : await this.d.getFactoryDefaults();
    let modelId: string | undefined;
    if (agent === 'worker') modelId = defaults.workerModelId;
    else if (agent === 'validator') modelId = defaults.validatorModelId;
    else modelId = modelDefaultForMode(defaultsModeForSummary(summary), defaults);
    if (!modelId)
      throw new Error('The Droid default model is unavailable. Choose a model explicitly.');
    return { ...settings, modelId };
  }

  private async effectiveModelId(summary: SessionSummary): Promise<string | undefined> {
    if (summary.modelId)
      return this.d.knownModel(summary.provider, summary.modelId)?.id ?? summary.modelId;
    if (summary.provider !== DEFAULT_PROVIDER)
      return this.d.providerDefaultModelId(summary.provider);
    const defaults = summary.droidProfile
      ? readFactoryDefaults(droidHome(summary.droidProfile))
      : await this.d.getFactoryDefaults();
    return modelDefaultForMode(defaultsModeForSummary(summary), defaults);
  }

  private async applyLive(
    live: LiveSession,
    agent: ConfigurableSessionRole,
    settings: ProviderModelSettings,
  ): Promise<void> {
    if (agent === 'primary') {
      await live.session.setModel(settings);
      return;
    }
    if (live.droid) await live.droid.updateSettings(createSessionSettingsForAgent(agent, settings));
  }

  private summaryPatch(
    agent: ConfigurableSessionRole,
    settings: ProviderModelSettings,
    provider: ProviderKind,
  ): Partial<SessionSummary> {
    const patch: Partial<SessionSummary> = {};
    // A cleared effort is stored as none.
    const effort = settings.reasoningEffort ?? undefined;
    if (agent === 'primary') {
      if (settings.modelId !== undefined) {
        patch.modelId = settings.modelId ?? undefined;
        patch.maxContextTokens =
          provider === 'droid'
            ? this.d.maxContextTokensForModel(settings.modelId ?? undefined)
            : undefined;
      }
      if (settings.reasoningEffort !== undefined) patch.reasoningEffort = effort;
      if (settings.ultracode !== undefined) patch.ultracode = settings.ultracode;
      if (settings.fastMode !== undefined) patch.fastMode = settings.fastMode;
      if (settings.contextWindowTokens !== undefined) {
        patch.contextWindowTokens = settings.contextWindowTokens;
        patch.maxContextTokens = undefined;
      }
    } else if (agent === 'worker') {
      if (settings.modelId !== undefined) patch.workerModelId = settings.modelId ?? undefined;
      if (settings.reasoningEffort !== undefined) patch.workerReasoningEffort = effort;
    } else {
      if (settings.modelId !== undefined) patch.validatorModelId = settings.modelId ?? undefined;
      if (settings.reasoningEffort !== undefined) patch.validatorReasoningEffort = effort;
    }
    return patch;
  }
}

export function createSessionSettingsForAgent(
  agent: ConfigurableSessionRole,
  settings: ProviderModelSettings,
): Record<string, unknown> {
  // Every Droid model publishes its levels, so a cleared effort never reaches
  // here in practice; Droid keeps its own when it does.
  const effort = settings.reasoningEffort
    ? factoryReasoningEffort(settings.reasoningEffort)
    : undefined;
  if (agent === 'primary') {
    return {
      ...(settings.modelId ? { modelId: settings.modelId, specModeModelId: settings.modelId } : {}),
      ...(effort !== undefined ? { reasoningEffort: effort, specModeReasoningEffort: effort } : {}),
    };
  }
  const missionSettings: Record<string, unknown> = {};
  if (agent === 'worker') {
    if (settings.modelId) missionSettings.workerModel = settings.modelId;
    if (effort !== undefined) missionSettings.workerReasoningEffort = effort;
  } else {
    if (settings.modelId) missionSettings.validationWorkerModel = settings.modelId;
    if (effort !== undefined) missionSettings.validationWorkerReasoningEffort = effort;
  }
  return Object.keys(missionSettings).length > 0 ? { missionSettings } : {};
}

// The harness's own effort when it reported one. Otherwise the saved effort
// stands, unless the new model is known not to run it: then it is cleared, so
// the chat never shows a level its model cannot use.
function effortAfterSwitch(
  reported: ReasoningEffort | undefined,
  saved: ReasoningEffort | undefined,
  model: ModelInfo | undefined,
): Pick<ProviderModelSettings, 'reasoningEffort'> {
  if (reported) return { reasoningEffort: reported };
  if (!saved || !model || model.supportedReasoningEfforts?.includes(saved)) return {};
  return { reasoningEffort: null };
}

function mergeSettings(
  previous: ProviderModelSettings | undefined,
  patch: ProviderModelSettings,
): ProviderModelSettings {
  return {
    ...previous,
    ...(patch.modelId !== undefined ? { modelId: patch.modelId } : {}),
    ...(patch.contextWindowTokens !== undefined
      ? { contextWindowTokens: patch.contextWindowTokens }
      : {}),
    ...(patch.reasoningEffort !== undefined ? { reasoningEffort: patch.reasoningEffort } : {}),
    ...(patch.ultracode !== undefined ? { ultracode: patch.ultracode } : {}),
    ...(patch.fastMode !== undefined ? { fastMode: patch.fastMode } : {}),
  };
}

// A preference the chat already has is not a change: applying it again would
// reach the provider and drop the window the chat was measured at for nothing.
function withoutCurrentPreferences(
  settings: ProviderModelSettings,
  summary: SessionSummary,
): ProviderModelSettings {
  const { ultracode, fastMode, contextWindowTokens, ...rest } = settings;
  return {
    ...rest,
    ...(ultracode !== undefined && ultracode !== (summary.ultracode ?? false) ? { ultracode } : {}),
    ...(fastMode !== undefined && fastMode !== (summary.fastMode ?? false) ? { fastMode } : {}),
    ...(contextWindowTokens !== undefined && contextWindowTokens !== summary.contextWindowTokens
      ? { contextWindowTokens }
      : {}),
  };
}
