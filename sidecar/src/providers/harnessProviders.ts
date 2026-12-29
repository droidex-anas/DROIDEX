import {
  HARNESS_CLI_PROVIDERS,
  harnessDefinition,
  type HARNESSES,
  type HarnessCliProvider,
  type ProviderKind,
} from '@droidex/protocol';

import type { HarnessApprovals } from './acp/acpHarness.js';
import type { HarnessQuestions } from './acp/acpQuestion.js';
import { LazyProvider } from './lazyProvider.js';
import type { ProbedProvider, ReportedMeter, UsageReading } from './session.js';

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

/** What a harness on the shared provider needs to run Bot and Project work. */
const APPROVALS: Partial<Record<HarnessCliProvider, () => Promise<HarnessApprovals>>> = {
  copilot: async () => (await import('./copilot/copilotApprovals.js')).copilotApprovals,
  grok: async () => (await import('./grok/grokApprovals.js')).grokApprovals,
  antigravity: async () =>
    (await import('./antigravity/antigravityApprovals.js')).antigravityApprovals,
};

/** Reads the plan's limits, for a harness on the shared provider that reports them outside ACP. */
const PLAN_LIMITS: Partial<
  Record<HarnessCliProvider, (signal: AbortSignal) => Promise<UsageReading>>
> = {
  copilot: async (signal) => (await import('./copilot/copilotUsage.js')).readCopilotUsage(signal),
  grok: async (signal) => (await import('./grok/grokUsage.js')).readGrokUsage(signal),
  antigravity: async (signal) =>
    (await import('./antigravity/antigravityUsage.js')).readAntigravityUsage(signal),
};

/** What a harness on the shared provider needs to answer outside a chat. */
const QUESTIONS: Partial<Record<HarnessCliProvider, () => Promise<HarnessQuestions>>> = {
  copilot: async () => (await import('./copilot/copilotQuestions.js')).copilotQuestions,
  antigravity: async () =>
    (await import('./antigravity/antigravityQuestions.js')).antigravityQuestions,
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
      const approvals = await APPROVALS[provider]?.();
      const questions = await QUESTIONS[provider]?.();
      return new AcpHarnessProvider(
        provider,
        harnessDefinition(provider),
        approvals,
        PLAN_LIMITS[provider],
        questions,
      );
    });
  return Object.fromEntries(
    HARNESS_CLI_PROVIDERS.map((provider) => [provider, load(provider)]),
  ) as Record<HarnessCliProvider, LazyProvider>;
}
