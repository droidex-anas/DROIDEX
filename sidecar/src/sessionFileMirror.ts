import type {
  SessionFileCacheEntry,
  SessionFileLaunchSettings,
  SessionFileNativeBinding,
  SessionFileReconciliation,
  SessionFileSnapshot,
} from './sessionFileCache.js';
import {
  applySessionFileEntries,
  mapSessionFileEntries,
  sameSessionFileEntries,
} from './sessionFileEntries.js';
import type { SessionSummary } from '@droidex/protocol';

export class SessionFileMirror {
  private readonly files = new Map<string, SessionFileCacheEntry>();
  private revisionValue = 0;

  get size(): number {
    return this.files.size;
  }

  summaries(): SessionSummary[] {
    const summaries: SessionSummary[] = [];
    for (const entry of this.files.values()) {
      if (entry.summary) summaries.push(structuredClone(entry.summary));
    }
    return summaries;
  }

  pathIndex(): Map<string, string> {
    return new Map(
      [...this.files.values()].map((entry) => [entry.providerSessionId, entry.path] as const),
    );
  }

  sessionLaunchSettings(providerSessionId: string): SessionFileLaunchSettings | undefined {
    const settings = this.files.get(providerSessionId)?.launchSettings;
    return settings ? { ...settings } : undefined;
  }

  nativeBindings(): Map<string, SessionFileNativeBinding> {
    const bindings = new Map<string, SessionFileNativeBinding>();
    for (const entry of this.files.values()) {
      if (entry.nativeBinding) bindings.set(entry.providerSessionId, { ...entry.nativeBinding });
    }
    return bindings;
  }

  /** How many chats these files change. A subagent's transcript is indexed too, but is no chat. */
  changedChats({ upserts, removedProviderSessionIds }: SessionFileReconciliation): number {
    const isChat = (entry?: SessionFileCacheEntry) =>
      Boolean(entry?.summary ?? entry?.nativeBinding);
    return (
      upserts.filter((entry) => isChat(entry) || isChat(this.files.get(entry.providerSessionId)))
        .length + removedProviderSessionIds.filter((id) => isChat(this.files.get(id))).length
    );
  }

  applyReconciliation(result: SessionFileReconciliation): boolean {
    if (result.previousRevision !== this.revisionValue) return false;
    applySessionFileEntries(this.files, result.upserts, result.removedProviderSessionIds);
    this.revisionValue = result.revision;
    return true;
  }

  replaceSnapshot(snapshot: SessionFileSnapshot): boolean {
    const changed =
      snapshot.revision !== this.revisionValue ||
      !sameSessionFileEntries(this.files, snapshot.entries);
    this.files.clear();
    for (const [id, entry] of mapSessionFileEntries(snapshot.entries)) this.files.set(id, entry);
    this.revisionValue = snapshot.revision;
    return changed;
  }
}
