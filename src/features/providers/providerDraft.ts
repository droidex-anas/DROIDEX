import { PROVIDER_KINDS, type ProviderKind, type ProviderStatus } from '@droidex/protocol';
import { getLocalStorage } from '../../lib/localStorage';
import { providerEnabled, runnableProviders } from './providerIdentity';

// The provider the next new session is created on. Sticky: the last pick is
// what the composer offers on the next chat and after a restart.
const STORAGE_KEY = 'droid-draft-provider';
const FALLBACK_PROVIDER: ProviderKind = 'droid';

function normalizeProvider(value: unknown): ProviderKind | undefined {
  return PROVIDER_KINDS.find((kind) => kind === value);
}

export function loadDraftProvider(): ProviderKind {
  try {
    return normalizeProvider(getLocalStorage()?.getItem(STORAGE_KEY)) ?? FALLBACK_PROVIDER;
  } catch {
    return FALLBACK_PROVIDER;
  }
}

// The provider a new session is actually created on. A settled unavailable
// pick falls back to the first runnable harness; no answer yet is only a
// pending probe, not a verdict, so a sticky pick survives the startup window.
export function effectiveProvider(
  draft: ProviderKind,
  statuses: ProviderStatus[],
  enabledAgents?: readonly ProviderKind[],
): ProviderKind {
  const fallback = enabledAgents?.[0] ?? FALLBACK_PROVIDER;
  const status = statuses.find((entry) => entry.provider === draft);
  if (!status) return providerEnabled(draft, enabledAgents) ? draft : fallback;
  if (status.readiness === 'ready' && providerEnabled(draft, enabledAgents)) return draft;
  return runnableProviders(statuses, enabledAgents)[0] ?? fallback;
}

export function saveDraftProvider(provider: ProviderKind): void {
  try {
    getLocalStorage()?.setItem(STORAGE_KEY, provider);
  } catch {
    /* ignore */
  }
}
