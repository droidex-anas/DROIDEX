import { useSyncExternalStore } from 'react';
import type { ProviderKind } from '@droidex/protocol';
import { onboardingEnabledAgents, subscribeEnabledAgents } from '../../lib/onboarding';

export function useEnabledAgents(): ProviderKind[] | undefined {
  return useSyncExternalStore(
    subscribeEnabledAgents,
    onboardingEnabledAgents,
    onboardingEnabledAgents,
  );
}
