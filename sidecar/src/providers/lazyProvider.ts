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
  ProviderAnswer,
  ProviderForkHandle,
  ProviderForkSource,
  ProviderModelSettings,
  ProviderOpenInput,
  ProviderQuestion,
  ProviderResumeInput,
  ProviderSession,
  SavedChat,
  SavedChatReplay,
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

  async savedChats(signal: AbortSignal): Promise<SavedChat[]> {
    return (await (await this.provider()).savedChats?.(signal)) ?? [];
  }

  async replaySavedChat(chat: SavedChat, signal: AbortSignal): Promise<SavedChatReplay> {
    const provider = await this.provider();
    if (!provider.replaySavedChat) throw new Error('This harness cannot replay a saved chat.');
    return provider.replaySavedChat(chat, signal);
  }

  async readUsage(signal: AbortSignal): Promise<UsageReading> {
    return (await this.provider()).readUsage(signal);
  }

  async ask(question: ProviderQuestion, signal: AbortSignal): Promise<ProviderAnswer> {
    const provider = await this.provider();
    if (!provider.ask) throw new Error('This harness cannot answer outside a chat.');
    return provider.ask(question, signal);
  }

  private provider(): Promise<ProbedProvider> {
    return (this.loading ??= this.load());
  }
}
