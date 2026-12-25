import type { SessionSummary } from '@droidex/protocol';
import { isBotTranscriptFile } from './history.js';
import { isBotSummary } from './ownedSession.js';
import type { LiveSession } from './SessionLifecycle.js';
import type { SessionRegistry } from './SessionRegistry.js';

/** Which chats are the Bot's: a Home segment or a child, live, restored or still launching. */
export class BotChats {
  /** Ids held before their session exists. */
  private readonly reserved = new Set<string>();

  constructor(private readonly registry: SessionRegistry<LiveSession>) {}

  /** Holds `id` as the Bot's before its session exists; the returned call lets it go. */
  reserve(id: string): () => void {
    this.reserved.add(id);
    return () => this.reserved.delete(id);
  }

  /** Whether `id` names a Bot chat, with or without a summary to show for it. */
  has(id: string): boolean {
    if (this.reserved.has(id)) return true;
    const summary = this.registry.resolveSummary(id);
    if (summary !== undefined) return this.owns(summary);
    return this.registry.isPersistedBotSession(id) || isBotTranscriptFile(id);
  }

  owns(summary: SessionSummary): boolean {
    return isBotSummary(summary) || this.reserved.has(summary.appSessionId);
  }

  /** Whether a Bot chat works in this folder, so the checkout is the Bot's to release or move. */
  worksIn(cwd: string): boolean {
    return this.registry.summariesWithin(cwd).some((chat) => this.owns(chat));
  }

  /** Every id a Bot chat answers to, so ordinary search and native listing skip them before limits. */
  aliases(): string[] {
    const ids = new Set<string>([...this.reserved, ...this.registry.persistedBotAliases()]);
    for (const chat of this.registry.listSummaries().sessions) {
      if (!this.owns(chat)) continue;
      ids.add(chat.appSessionId);
      if (chat.providerSessionId) ids.add(chat.providerSessionId);
      if (chat.resumeId) ids.add(chat.resumeId);
      for (const oldId of chat.compactedFromProviderSessionIds ?? []) ids.add(oldId);
    }
    return [...ids];
  }
}
