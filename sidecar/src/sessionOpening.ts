// What a session opens with: the settings and summary a create command resolves
// to, and the summary a resumed runtime projects from its stored record.
import type { CompactionTokenLimitPatch } from './compaction.js';
import type { SessionInitResult } from './DroidRuntime.js';
import { reasoningValue } from './modelCatalog.js';
import { modelDefaultForMode, reasoningDefaultForMode } from './modeDefaults.js';
import type {
  Autonomy,
  ClientCommand,
  FactoryDefaultSettings,
  ReasoningEffort,
  SessionInteractionMode,
  SessionSummary,
  ProviderKind,
} from '@droidex/protocol';
import { DEFAULT_PROVIDER } from './providers/providerKind.js';
import { stripLeadingTeammateTags } from './teammates/teammateTags.js';
import { normalizeAutonomy, stringValue } from './values.js';

function classifySession(
  init: SessionInitResult,
  historical?: SessionSummary,
): Pick<SessionSummary, 'sessionPurpose' | 'interactionMode' | 'role'> {
  const decompType = stringValue(init.session?.decompSessionType);
  if (decompType === 'worker' || decompType === 'validator') {
    throw new Error('Child provider sessions cannot be resumed as top-level sessions.');
  }
  const isSpec =
    init.settings?.interactionMode === 'spec' || historical?.interactionMode === 'spec';
  return {
    sessionPurpose: historical?.sessionPurpose ?? 'chat',
    interactionMode: isSpec ? 'spec' : 'auto',
    role: 'primary',
  };
}

// session.create must carry an explicit autonomy snapshot chosen by the
// sender; the sidecar never invents one. Anything missing or invalid fails
// fast instead of silently falling back to a default.
export function requireAutonomyForCommand(command: { autonomy?: Autonomy }): Autonomy {
  const autonomy = normalizeAutonomy(command.autonomy);
  if (!autonomy) {
    throw new Error(
      'session.create requires an explicit autonomy level (off, low, medium, or high)',
    );
  }
  return autonomy;
}

// Factory's defaults are the Droid CLI's own, so a session on another provider
// starts on the model and reasoning effort the command named, or on whatever
// its own harness is configured with.
export function createModelDefaultsForProvider(
  provider: ProviderKind,
  mode: SessionInteractionMode,
  command: Pick<SessionSummary, 'modelId' | 'reasoningEffort' | 'contextWindowTokens'>,
  defaults: Parameters<typeof createModelDefaultsForMode>[2],
): Pick<SessionSummary, 'modelId' | 'reasoningEffort' | 'contextWindowTokens'> {
  if (provider === DEFAULT_PROVIDER) return createModelDefaultsForMode(mode, command, defaults);
  return {
    ...(command.modelId !== undefined ? { modelId: command.modelId } : {}),
    ...(command.reasoningEffort !== undefined ? { reasoningEffort: command.reasoningEffort } : {}),
    ...(command.contextWindowTokens !== undefined
      ? { contextWindowTokens: command.contextWindowTokens }
      : {}),
  };
}

function createModelDefaultsForMode(
  mode: SessionInteractionMode,
  command: { modelId?: string; reasoningEffort?: ReasoningEffort },
  defaults: Pick<
    FactoryDefaultSettings,
    'modelId' | 'reasoningEffort' | 'specModelId' | 'specReasoningEffort'
  >,
): { modelId?: string; reasoningEffort?: ReasoningEffort } {
  const modelId = command.modelId ?? modelDefaultForMode(mode, defaults);
  const reasoningEffort = command.reasoningEffort ?? reasoningDefaultForMode(mode, defaults);
  return {
    ...(modelId !== undefined ? { modelId } : {}),
    ...(reasoningEffort !== undefined ? { reasoningEffort } : {}),
  };
}

type SessionCreateCommand = Extract<ClientCommand, { type: 'session.create' }>;

export function createInteractionModeForCommand(
  command: SessionCreateCommand,
  defaults: FactoryDefaultSettings,
): SessionInteractionMode {
  return command.interactionMode ?? defaults.interactionMode ?? 'auto';
}

export function buildCreatedSessionSummary(input: {
  command: SessionCreateCommand;
  appSessionId: string;
  interactionMode: SessionInteractionMode;
  primary: ReturnType<typeof createModelDefaultsForProvider>;
  compactionModel: string;
  autonomy: Autonomy;
  provider: ProviderKind;
  // The provider's own handle for reopening the conversation, when it keeps one.
  resumeId?: string;
  canvasTools?: SessionSummary['canvasTools'];
  projectTools?: SessionSummary['projectTools'];
  maxContextTokens?: number;
  compactionTokenLimit?: number;
  now: number;
}): SessionSummary {
  const { command, appSessionId, primary } = input;
  const cwd = command.cwd ?? '';
  return {
    appSessionId,
    providerSessionId: appSessionId,
    provider: input.provider,
    ...(command.droidProfile ? { droidProfile: command.droidProfile } : {}),
    ...(input.provider !== DEFAULT_PROVIDER ? { fastMode: command.fastMode ?? false } : {}),
    ...(command.ultracode !== undefined ? { ultracode: command.ultracode } : {}),
    ...(input.resumeId ? { resumeId: input.resumeId } : {}),
    ...(input.canvasTools ? { canvasTools: input.canvasTools } : {}),
    ...(input.projectTools ? { projectTools: input.projectTools } : {}),
    sessionPurpose: command.sessionPurpose,
    interactionMode: input.interactionMode,
    role: 'primary',
    title: command.title,
    goal: command.goal,
    cwd,
    workspaceKind: cwd ? 'folder' : 'none',
    ...(primary.modelId !== undefined ? { modelId: primary.modelId } : {}),
    ...(primary.contextWindowTokens !== undefined
      ? { contextWindowTokens: primary.contextWindowTokens }
      : {}),
    ...(primary.reasoningEffort !== undefined ? { reasoningEffort: primary.reasoningEffort } : {}),
    compactionModel: input.compactionModel,
    autonomy: input.autonomy,
    phase: 'intake',
    streaming: false,
    queuedSends: 0,
    features: [],
    tokensIn: 0,
    tokensOut: 0,
    contextTokens: 0,
    ...(input.maxContextTokens !== undefined ? { maxContextTokens: input.maxContextTokens } : {}),
    ...(input.compactionTokenLimit !== undefined
      ? { compactionTokenLimit: input.compactionTokenLimit }
      : {}),
    createdAt: input.now,
    updatedAt: input.now,
  };
}

// A provider that keeps no session file of its own has no init result to read
// its state back from: the stored summary is the session's own record. Without
// one there is nothing to reopen, so the resume fails instead of quietly
// starting a fresh conversation under the same identity.
export function buildResumedProviderSummary(
  historical: SessionSummary | undefined,
  appSessionId: string,
): SessionSummary {
  if (!historical)
    throw new Error(`Session ${appSessionId} has no stored transcript to reopen from.`);
  return {
    ...historical,
    appSessionId,
    providerSessionId: historical.providerSessionId ?? appSessionId,
    phase: historical.phase === 'running' ? 'paused' : historical.phase,
    streaming: false,
    queuedSends: 0,
    pendingSteers: [],
  };
}

interface BuildResumedSessionInput {
  init: SessionInitResult;
  historical?: SessionSummary | undefined;
  appSessionId: string;
  providerSessionId: string;
  defaults: FactoryDefaultSettings;
  maxContextTokensForModel: (modelId?: string) => number | undefined;
  isTeammate: (name: string) => boolean;
  now: number;
}

// The provider's own resume handle, when a stored summary carries one.
export const resumeHandle = (summary: SessionSummary | undefined) =>
  summary?.resumeId ? { resumeId: summary.resumeId } : {};

export function buildResumedSession(input: BuildResumedSessionInput): {
  summary: SessionSummary;
  exposedCompaction: CompactionTokenLimitPatch;
} {
  const classification = classifySession(input.init, input.historical);
  return {
    summary: {
      appSessionId: input.appSessionId,
      providerSessionId: input.providerSessionId,
      compactedFromProviderSessionIds: input.historical?.compactedFromProviderSessionIds ?? [],
      provider: input.historical?.provider ?? DEFAULT_PROVIDER,
      ...resumeHandle(input.historical),
      ...(input.historical?.droidProfile ? { droidProfile: input.historical.droidProfile } : {}),
      ...(input.historical?.teammate ? { teammate: input.historical.teammate } : {}),
      ...(input.historical?.startedBy ? { startedBy: input.historical.startedBy } : {}),
      ...(input.historical?.reportWakes !== undefined
        ? { reportWakes: input.historical.reportWakes }
        : {}),
      ...classification,
      ...resumedLocation(input),
      ...resumedModelSettings(input),
      phase: input.historical?.phase ?? 'paused',
      streaming: false,
      queuedSends: 0,
      features: [],
      ...resumedUsage(input.historical),
      createdAt: input.historical?.createdAt ?? input.now,
      // Resuming (to read or to prepare a send) is not user-visible activity:
      // keep the historical updatedAt so the session does not jump to the top
      // of the sidebar or read as unread. A real turn moves it when it settles.
      updatedAt: input.historical?.updatedAt ?? input.now,
    },
    exposedCompaction: exposedCompaction(input.init),
  };
}

function resumedLocation(
  input: BuildResumedSessionInput,
): Pick<SessionSummary, 'title' | 'goal' | 'cwd' | 'workspaceKind'> {
  const historical = input.historical;
  const cwd =
    historical?.workspaceKind === 'none'
      ? ''
      : firstNonEmpty(
          historical?.cwd,
          stringValue(input.init.cwd),
          stringValue(input.init.session?.cwd),
        );
  const title = firstNonEmpty(
    stringValue(input.init.session?.title),
    stringValue(input.init.session?.sessionTitle),
    historical?.title,
  );
  const clean = title.length > 0 ? stripLeadingTeammateTags(title, input.isTeammate) : '';
  return {
    title: clean.length > 0 ? clean : `Session ${input.providerSessionId.slice(0, 8)}`,
    goal: historical?.goal ?? '',
    cwd,
    workspaceKind: cwd ? 'folder' : (historical?.workspaceKind ?? 'none'),
  };
}

type ResumedModelSettings = Pick<SessionSummary, 'autonomy' | 'compactionModel'> &
  Partial<Pick<SessionSummary, 'modelId' | 'reasoningEffort' | 'maxContextTokens'>>;

function resumedModelSettings(input: BuildResumedSessionInput): ResumedModelSettings {
  return {
    ...resumedBaseModelSettings(input),
    ...resumedPrimaryModelSettings(input),
  };
}

function resumedBaseModelSettings(
  input: BuildResumedSessionInput,
): Pick<ResumedModelSettings, 'autonomy' | 'compactionModel'> {
  const { init, historical, defaults } = input;
  return {
    compactionModel:
      init.settings?.compactionModel ??
      historical?.compactionModel ??
      defaults.compactionModel ??
      'current-model',
    autonomy: historical?.autonomy ?? normalizeAutonomy(init.settings?.autonomyLevel) ?? 'off',
  };
}

function resumedPrimaryModelSettings(
  input: BuildResumedSessionInput,
): Partial<ResumedModelSettings> {
  const { init, historical, defaults } = input;
  const modelId = init.settings?.modelId ?? historical?.modelId ?? defaults.modelId;
  const reasoningEffort =
    reasoningValue(init.settings?.reasoningEffort) ??
    historical?.reasoningEffort ??
    defaults.reasoningEffort;
  const maxContextTokens = historical?.maxContextTokens ?? input.maxContextTokensForModel(modelId);
  return {
    ...(modelId !== undefined ? { modelId } : {}),
    ...(reasoningEffort !== undefined ? { reasoningEffort } : {}),
    ...(maxContextTokens !== undefined ? { maxContextTokens } : {}),
  };
}

type ResumedUsage = Pick<SessionSummary, 'tokensIn' | 'tokensOut' | 'contextTokens'> &
  Partial<
    Pick<
      SessionSummary,
      'contextRemainingTokens' | 'contextAccuracy' | 'contextUpdatedAt' | 'autoCompactions'
    >
  >;

function resumedUsage(historical?: SessionSummary): ResumedUsage {
  return {
    tokensIn: historical?.tokensIn ?? 0,
    tokensOut: historical?.tokensOut ?? 0,
    // Current-context telemetry is live provider state, not durable session
    // history. A resumed session refreshes it immediately; carrying an old
    // exact stream reading across clients can pin the meter at 100% forever.
    contextTokens: 0,
    ...(historical?.autoCompactions !== undefined
      ? { autoCompactions: historical.autoCompactions }
      : {}),
  };
}

function exposedCompaction(init: SessionInitResult): CompactionTokenLimitPatch {
  return {
    ...(init.settings?.compactionTokenLimit !== undefined
      ? { compactionTokenLimit: init.settings.compactionTokenLimit }
      : {}),
    ...(init.settings?.compactionTokenLimitPerModel !== undefined
      ? { compactionTokenLimitPerModel: init.settings.compactionTokenLimitPerModel }
      : {}),
  };
}

function firstNonEmpty(...values: (string | undefined)[]): string {
  return values.find(Boolean) ?? '';
}
