import {
  HARNESS_CLI_PROVIDERS,
  harnessDefinition,
  type HARNESSES,
  type HarnessCliProvider,
  type ProviderKind,
} from '@droidex/protocol';

import { LazyProvider } from './lazyProvider.js';
import type { ProbedProvider, ReportedMeter } from './session.js';

type OwnRuntimeHarness = {
  [Kind in HarnessCliProvider]: (typeof HARNESSES)[Kind]['runtime'] extends { kind: 'own' }
    ? Kind
    : never;
}[HarnessCliProvider];

type UsagePushed = (provider: ProviderKind, meters: ReportedMeter[]) => void;

const OWN_PROVIDERS: Record<OwnRuntimeHarness, (pushed: UsagePushed) => Promise<ProbedProvider>> = {
  claude: async (pushed) => {
    const { ClaudeProvider } = await import('./claude/ClaudeProvider.js');
    return new ClaudeProvider((meters) => {
      pushed('claude', meters);
    });
  },
  codex: async (pushed) => {
    const { CodexProvider } = await import('./codex/CodexProvider.js');
    return new CodexProvider((meters) => {
      pushed('codex', meters);
    });
  },
  devin: async () => {
    const { DevinProvider } = await import('./devin/DevinProvider.js');
    return new DevinProvider();
  },
  opencode: async () => {
    const { OpenCodeProvider } = await import('./opencode/OpenCodeProvider.js');
    return new OpenCodeProvider();
  },
};

function hasOwnProvider(provider: HarnessCliProvider): provider is OwnRuntimeHarness {
  return provider in OWN_PROVIDERS;
}

/** A provider for every harness but Droid, which the daemon runs. */
export function harnessProviders(pushed: UsagePushed): Record<HarnessCliProvider, LazyProvider> {
  const load = (provider: HarnessCliProvider) =>
    new LazyProvider(provider, async () => {
      if (hasOwnProvider(provider)) return OWN_PROVIDERS[provider](pushed);
      const { AcpHarnessProvider } = await import('./acp/AcpHarnessProvider.js');
      const approvals =
        provider === 'grok' ? (await import('./grok/grokApprovals.js')).grokApprovals : undefined;
      return new AcpHarnessProvider(provider, harnessDefinition(provider), approvals);
    });
  return Object.fromEntries(
    HARNESS_CLI_PROVIDERS.map((provider) => [provider, load(provider)]),
  ) as Record<HarnessCliProvider, LazyProvider>;
}
