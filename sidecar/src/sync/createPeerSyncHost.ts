import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { isRecord, type SessionSummary, type Teammate } from '@droidex/protocol';
import { chatFolder, droidexUserDataDir, providerSessionsDir } from '../droidexPaths.js';
import { sessionFilePath } from '../history.js';
import { SESSION_SETTINGS } from '../historyWriteStatements.js';
import type { LibraryService } from '../library/LibraryService.js';
import { DEFAULT_PROVIDER } from '../providers/providerKind.js';
import type { SessionManager } from '../SessionManager.js';
import type {
  PeerSessionBundle,
  PeerSessionDigest,
  PeerSyncHost,
} from './peerSyncProtocol.js';
import {
  mergeTranscriptFile,
  resolveSyncedTranscriptPath,
  sha256,
} from './transcriptMerge.js';

export interface PeerSyncHostDeps {
  manager: SessionManager;
  library: LibraryService;
  onTeammatesMerged?: (teammates: readonly Teammate[]) => void;
  sessionsRoot?: string;
  fallbackSyncedDir?: string;
  resolveTranscriptPath?: (lookupId: string) => string | undefined;
}

function readLines(text: string): string[] {
  return text.split('\n').filter((line) => line.trim().length > 0);
}

async function readTextIfPresent(path: string): Promise<string | undefined> {
  try {
    return await readFile(path, 'utf8');
  } catch (error) {
    if (isRecord(error) && error.code === 'ENOENT') return undefined;
    throw error;
  }
}

function tailHashOf(lines: readonly string[]): string {
  if (lines.length === 0) return '';
  return sha256(lines.slice(-3).join('\n'));
}

function ownTeammateFromBundle(bundle: PeerSessionBundle): { id: string } | undefined {
  const fromSetting = bundle.settings[`${SESSION_SETTINGS.teammate}${bundle.appSessionId}`];
  if (fromSetting) {
    try {
      const parsed: unknown = JSON.parse(fromSetting);
      if (isRecord(parsed) && parsed.own === true && typeof parsed.id === 'string' && parsed.id) {
        return { id: parsed.id };
      }
    } catch {
      // Fall through to summary check.
    }
  }
  const summaryTeammate = bundle.summary.teammate;
  if (
    isRecord(summaryTeammate) &&
    summaryTeammate.own === true &&
    typeof summaryTeammate.id === 'string' &&
    summaryTeammate.id
  ) {
    return { id: summaryTeammate.id };
  }
  return undefined;
}

function transcriptLookupId(summary: SessionSummary): string {
  return summary.provider === DEFAULT_PROVIDER
    ? (summary.providerSessionId ?? summary.appSessionId)
    : summary.appSessionId;
}

/** Connects PeerSyncService to the running sidecar's sessions, Library, and teammates. */
export function createPeerSyncHost({
  manager,
  library,
  onTeammatesMerged,
  sessionsRoot,
  fallbackSyncedDir,
  resolveTranscriptPath = sessionFilePath,
}: PeerSyncHostDeps): PeerSyncHost {
  return {
    listTeammates: async () => manager.teammates.list(),
    mergeTeammates: async (incoming) => {
      const { changed, merged } = await manager.teammates.mergeFromPeer(incoming);
      if (changed) onTeammatesMerged?.(merged);
      return changed;
    },

    listMemoryDigests: async () => (library.closed ? [] : library.listMemorySyncDigests()),
    readMemories: async (ids) => (library.closed ? [] : library.readMemorySyncRows(ids)),
    upsertMemories: async (rows) => (library.closed ? 0 : library.upsertSyncedMemories(rows)),

    listArtifactDigests: async () => (library.closed ? [] : library.listArtifactSyncDigests()),
    readArtifacts: async (ids) => (library.closed ? [] : library.readArtifactSyncBundles(ids)),
    upsertArtifacts: async (bundles) =>
      library.closed ? 0 : library.upsertSyncedArtifacts(bundles),

    hasObject: async (hash) => (library.closed ? false : library.hasSyncedObject(hash)),
    readObject: async (hash) => (library.closed ? undefined : library.readSyncedObject(hash)),
    writeObject: async (hash, data) => {
      if (!library.closed) library.writeSyncedObject(hash, data);
    },

    listSessionDigests: async () => {
      await manager.whenSessionHistoryReady();
      const digests: PeerSessionDigest[] = [];
      for (const summary of manager.registry.listSummaries().sessions) {
        if (!manager.registry.isAppOwned(summary)) continue;
        const path = resolveTranscriptPath(transcriptLookupId(summary));
        if (!path) continue;
        const raw = await readTextIfPresent(path);
        if (raw === undefined) continue;
        const lines = readLines(raw);
        digests.push({
          appSessionId: summary.appSessionId,
          providerSessionId: summary.providerSessionId ?? summary.appSessionId,
          updatedAt: summary.updatedAt,
          lineCount: lines.length,
          tailHash: tailHashOf(lines),
          ...(summary.teammate ? { teammateId: summary.teammate.id } : {}),
          ...(summary.teammate?.own ? { teammateOwn: true } : {}),
          sessionPurpose: summary.sessionPurpose,
        });
      }
      return digests;
    },

    readSessionBundle: async (appSessionId, fromLine) => {
      await manager.whenSessionHistoryReady();
      const summary = manager.exportPeerSessionSummary(appSessionId);
      if (!summary) return undefined;
      const path = resolveTranscriptPath(transcriptLookupId(summary));
      if (!path) return undefined;
      const raw = await readTextIfPresent(path);
      if (raw === undefined) return undefined;
      const allLines = readLines(raw);
      const safeFrom = Math.min(Math.max(0, fromLine), allLines.length);
      const settingsJson = await readTextIfPresent(path.replace(/\.jsonl$/, '.settings.json'));
      return {
        appSessionId: summary.appSessionId,
        providerSessionId: summary.providerSessionId ?? summary.appSessionId,
        summary: summary as unknown as Record<string, unknown>,
        settings: manager.readPeerSessionSettings(appSessionId),
        fromLine: safeFrom,
        totalLines: allLines.length,
        lines: allLines.slice(safeFrom),
        ...(settingsJson !== undefined ? { settingsJson } : {}),
      };
    },

    ingestSessionDelta: async (bundle) => {
      await manager.whenSessionHistoryReady();
      const provider =
        typeof bundle.summary.provider === 'string' ? bundle.summary.provider : DEFAULT_PROVIDER;
      const isDroid = provider === DEFAULT_PROVIDER;
      const lookupId = isDroid ? bundle.providerSessionId : bundle.appSessionId;
      const existingPath = resolveTranscriptPath(lookupId);
      const ownTeammate = ownTeammateFromBundle(bundle);
      const cwd = typeof bundle.summary.cwd === 'string' ? bundle.summary.cwd : undefined;
      const sessionPurpose =
        typeof bundle.summary.sessionPurpose === 'string'
          ? bundle.summary.sessionPurpose
          : undefined;

      const transcriptPath = isDroid
        ? resolveSyncedTranscriptPath({
            providerSessionId: bundle.providerSessionId,
            sessionsRoot: sessionsRoot ?? join(homedir(), '.factory', 'sessions'),
            fallbackSyncedDir: fallbackSyncedDir ?? join(providerSessionsDir(), 'synced'),
            existingPath,
            teammateFolder: ownTeammate ? chatFolder(ownTeammate) : undefined,
            botHomeFolder: join(droidexUserDataDir(), 'bot', 'home', 'bot'),
            sessionPurpose,
            cwd,
          })
        : (existingPath ?? join(providerSessionsDir(), `${bundle.appSessionId}.jsonl`));

      const fileChanged = await mergeTranscriptFile(
        transcriptPath,
        bundle.lines,
        bundle.settingsJson,
      );
      const prev = manager.exportPeerSessionSummary(bundle.appSessionId);
      const incomingUpdatedAt =
        typeof bundle.summary.updatedAt === 'number' ? bundle.summary.updatedAt : 0;
      const summaryNewer = !prev || incomingUpdatedAt > prev.updatedAt;
      if (!fileChanged && !summaryNewer) return false;

      await manager.applyPeerSessionSync({
        summary: bundle.summary as unknown as SessionSummary,
        settings: bundle.settings,
        transcriptPath,
      });
      return true;
    },
  };
}
