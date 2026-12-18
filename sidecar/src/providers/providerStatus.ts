import { isAbsolute } from 'node:path';
import {
  type ModelInfo,
  type ProviderStatus,
  PROVIDER_KINDS,
  type ProviderKind,
} from '@droidex/protocol';

// What each provider can do for the user right now, ordered by PROVIDER_KINDS.
// Pure over what the manager already knows so it can be emitted on any event
// without probing: `droidPath` is DroidRuntime's resolved CLI path,
// `droidAuthenticated` whether a CLI login or explicit API key can run it,
// `droidModels` the catalog the manager publishes, and `probed` the last answer
// from ProviderProbes. A provider is omitted until it has been probed once,
// which the picker reads as "still checking".
export function providerStatuses(
  droidPath: string,
  droidAuthenticated: boolean,
  droidModels: ModelInfo[],
  droidDefaultModelId: string | undefined,
  probed: (provider: ProviderKind) => ProviderStatus | undefined,
): ProviderStatus[] {
  return PROVIDER_KINDS.flatMap((provider) => {
    if (provider === 'droid')
      return [droidStatus(droidPath, droidAuthenticated, droidModels, droidDefaultModelId)];
    const status = probed(provider);
    return status ? [status] : [];
  });
}

// Droid's default is the Factory setting the manager already resolves; every
// other provider reports its own with its probe.
function droidStatus(
  droidPath: string,
  authenticated: boolean,
  models: ModelInfo[],
  defaultModelId: string | undefined,
): ProviderStatus {
  // resolveDroidPath() returns an absolute executable when the CLI is installed
  // and the bare `droid` name when nothing was found, so the path is the signal.
  // A provider that cannot run offers no models, however stale the cache is.
  if (!isAbsolute(droidPath))
    return unavailableStatus('droid', 'missing', 'Droid CLI not found on this machine.');
  if (!authenticated)
    return unavailableStatus('droid', 'unauthenticated', 'Run droid login to sign in.');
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
