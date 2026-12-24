import type { DroidProfile, SessionSummary } from '@droidex/protocol';
import { errMsg } from './errors.js';
import { sessionFilePath } from './history.js';
import { statSessionFile } from './historyDiscovery.js';
import { summarizeSessionFile } from './historySessionFileCache.js';
import {
  locateAnyNativeDroidSessionFile,
  locateNativeDroidSessionFile,
} from './nativeSessionImport.js';
import type { SessionFileChange } from './sessionFileCache.js';

interface ClaimOrganizedHistory {
  appSessionIds(): string[];
  syncSummaries(summaries: SessionSummary[]): boolean | undefined;
  flush?(): Promise<void>;
}

interface ClaimOrganizedStore {
  organizedAppSessionIds(): string[];
  isOutsideDroidNoticeShown(): boolean;
  markOutsideDroidNoticeShown(): void;
}

interface SessionFileIndexer {
  indexNow(change: SessionFileChange | null): Promise<void>;
}

// Upgrade path: outside Droid chats the user pinned or renamed stay owned
// by claiming them into canonical app_sessions without touching disk files.
export async function claimOrganizedOutsideDroidSessions(
  history: ClaimOrganizedHistory,
  chatOrganization: ClaimOrganizedStore,
  sessionFiles: SessionFileIndexer,
  indexClaimed = false,
): Promise<void> {
  const organizedIds = chatOrganization.organizedAppSessionIds();
  if (organizedIds.length === 0) return;
  const owned = new Set(history.appSessionIds());
  const claimed: SessionSummary[] = [];
  const changes: SessionFileChange[] = [];
  for (const id of organizedIds) {
    if (owned.has(id)) continue;
    const located = locateAnyNativeDroidSessionFile(id);
    if (!located) continue;
    const stat = statSessionFile(located.path);
    if (!stat) continue;
    const { summary } = summarizeSessionFile(id, stat);
    if (!summary) continue;
    claimed.push(summary);
    changes.push({ providerSessionId: id, path: located.path });
  }
  if (claimed.length === 0) return;
  history.syncSummaries(claimed);
  await history.flush?.();
  if (indexClaimed) {
    for (const change of changes) {
      await sessionFiles.indexNow(change);
    }
  }
}

export function claimImportedOrganizedChats(
  history: ClaimOrganizedHistory,
  chatOrganization: ClaimOrganizedStore,
  sessionFiles: SessionFileIndexer,
): void {
  void claimOrganizedOutsideDroidSessions(history, chatOrganization, sessionFiles, true).catch(
    (error: unknown) => {
      console.error(`Failed to claim imported organized chats: ${errMsg(error)}`);
    },
  );
}

export class OutsideDroidNoticeTracker {
  private pending = 0;

  take(
    consumePruned: (() => number) | undefined,
    chatOrganization: Pick<
      ClaimOrganizedStore,
      'isOutsideDroidNoticeShown' | 'markOutsideDroidNoticeShown'
    >,
  ): number {
    const newlyPruned = consumePruned?.() ?? 0;
    if (newlyPruned > 0) this.pending += newlyPruned;
    if (chatOrganization.isOutsideDroidNoticeShown()) {
      this.pending = 0;
      return 0;
    }
    if (this.pending <= 0) return 0;
    const count = this.pending;
    this.pending = 0;
    chatOrganization.markOutsideDroidNoticeShown();
    return count;
  }
}

// Handles the race where a Droid subagent's file lands on disk before its
// providerSessionId is announced to the watcher.
export function indexUnseenChildFile(
  sessionFiles: SessionFileIndexer,
  providerSessionId: string,
  droidProfile?: DroidProfile,
): void {
  if (sessionFilePath(providerSessionId)) return;
  const located = locateNativeDroidSessionFile(providerSessionId, droidProfile);
  if (!located) return;
  void sessionFiles.indexNow({ providerSessionId, path: located.path }).catch((error: unknown) => {
    console.error(`Child session file index failed: ${errMsg(error)}`);
  });
}
