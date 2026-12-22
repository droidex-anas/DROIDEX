import { isAbsolute } from 'node:path';
import {
  catalogModel,
  type ModelInfo,
  type ProviderStatus,
  PROVIDER_KINDS,
  type ProviderKind,
  type SessionSummary,
} from '@droidex/protocol';
import { hasExtendedContext } from './claude/claudeContextWindow.js';

// What each provider can do for the user right now, ordered by PROVIDER_KINDS.
// Pure over what the manager already knows so it can be emitted on any event
// without probing: `droidPath` is DroidRuntime's resolved CLI path,
// `droidModels` the catalog the manager publishes, and `probed` the last answer
// from ProviderProbes. A provider is omitted until it has been probed once,
// which the picker reads as "still checking".
export function providerStatuses(
  droidPath: string,
  droidModels: ModelInfo[],
  droidDefaultModelId: string | undefined,
  probed: (provider: ProviderKind) => ProviderStatus | undefined,
): ProviderStatus[] {
  return PROVIDER_KINDS.flatMap((provider) => {
    if (provider === 'droid') return [droidStatus(droidPath, droidModels, droidDefaultModelId)];
    const status = probed(provider);
    return status ? [status] : [];
  });
}

type ModelSelection = Pick<SessionSummary, 'modelId' | 'contextWindowTokens'>;

/**
 * The model a chat runs: its saved one as the harness lists it now, or the
 * harness's default. An id saved with the CLI's `[1m]` suffix keeps that window,
 * and a chat on the default keeps the window that default asks for.
 * A window larger than the model's own is dropped: a harness fallback can leave
 * a chat pinned to one its new model does not offer.
 */
export function modelToRun(
  status: ProviderStatus | undefined,
  saved: ModelSelection,
): ModelSelection {
  const { modelId = status?.defaultModelId, contextWindowTokens } = saved;
  const model = catalogModel(status?.models ?? [], modelId);
  const id = model?.id ?? modelId;
  const savedExtended = hasExtendedContext(modelId) && model?.maxContextTokens === 1_000_000;
  const defaultWindow =
    id === status?.defaultModelId ? status?.defaultContextWindowTokens : undefined;
  const window = contextWindowTokens ?? (savedExtended ? 1_000_000 : defaultWindow);
  const tooLarge = window !== undefined && window > (model?.maxContextTokens ?? window);
  return {
    modelId: id,
    // Always present, so assigning this over a saved chat clears its pin.
    contextWindowTokens: tooLarge ? undefined : window,
  };
}

// Droid's default is the Factory setting the manager already resolves; every
// other provider reports its own with its probe.
function droidStatus(
  droidPath: string,
  models: ModelInfo[],
  defaultModelId: string | undefined,
): ProviderStatus {
  // resolveDroidPath() returns an absolute executable when the CLI is installed
  // and the bare `droid` name when nothing was found, so the path is the signal.
  // A provider that cannot run offers no models, however stale the cache is.
  if (!isAbsolute(droidPath))
    return unavailableStatus('droid', 'missing', 'Droid CLI not found on this machine.');
  return {
    provider: 'droid',
    readiness: 'ready',
    ...(defaultModelId ? { defaultModelId } : {}),
    models,
  };
}

export function unavailableStatus(
  provider: ProviderKind,
  readiness: ProviderStatus['readiness'],
  message: string,
  version?: string,
): ProviderStatus {
  return { provider, readiness, message, models: [], ...(version ? { version } : {}) };
}
