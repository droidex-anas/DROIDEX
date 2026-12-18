import { useStoreSelector } from '../../hooks/useStore';
import type { ProviderKind } from '@droidex/protocol';
import { effectiveProvider } from '../providers/providerDraft';
import { useEnabledAgents } from '../providers/useEnabledAgents';

// The harness a new chat is created on, as the composer resolves it.
export function useDraftHarness(): ProviderKind {
  const enabledAgents = useEnabledAgents();
  return useStoreSelector((state) =>
    effectiveProvider(state.draftProvider, state.providerStatuses, enabledAgents),
  );
}
