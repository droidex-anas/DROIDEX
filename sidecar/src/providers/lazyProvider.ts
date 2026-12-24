import type {
  ModelInfo,
  ProviderKind,
  ProviderStatus,
  SkillInfo,
  TranscriptEvent,
} from '@droidex/protocol';

import type {
  ProbedProvider,
  ProviderAgentTranscriptSource,
  ProviderForkHandle,
  ProviderForkSource,
  ProviderModelSettings,
  ProviderOpenInput,
  ProviderResumeInput,
  ProviderSession,
  UsageReading,
} from './session.js';

// A provider whose module loads with its first probe or session, never at
// sidecar start: the agent SDK behind Claude Code alone is a 60 ms parse, and
// the first sessions list must not wait for it. Only the import is deferred;
// every call reaches the real provider.
export class LazyProvider implements ProbedProvider {
  private loading?: Promise<ProbedProvider>;

  constructor(
    readonly kind: ProviderKind,
    private readonly load: () => Promise<ProbedProvider>,
  ) {}

  async validateModelSettings(settings: ProviderModelSettings): Promise<void> {
    await (await this.provider()).validateModelSettings?.(settings);
  }

  async create(input: ProviderOpenInput): Promise<ProviderSession> {
    return (await this.provider()).create(input);
  }

  async resume(providerSessionId: string, input: ProviderResumeInput): Promise<ProviderSession> {
    return (await this.provider()).resume(providerSessionId, input);
  }

  async fork(source: ProviderForkSource): Promise<ProviderForkHandle> {
    return (await this.provider()).fork(source);
  }

  async readAgentTranscript(
    source: ProviderAgentTranscriptSource,
  ): Promise<TranscriptEvent[] | undefined> {
    return (await this.provider()).readAgentTranscript?.(source);
  }

  async probe(
    signal: AbortSignal,
    publishItems: (items: SkillInfo[]) => void,
    publishModels?: (models: ModelInfo[]) => void,
  ): Promise<ProviderStatus> {
    return (await this.provider()).probe(signal, publishItems, publishModels);
  }

  async readUsage(signal: AbortSignal): Promise<UsageReading> {
    return (await this.provider()).readUsage(signal);
  }

  private provider(): Promise<ProbedProvider> {
    return (this.loading ??= this.load());
  }
}
