import { bridge } from '../../lib/bridge';
import { getBridgeInfo } from '../../lib/desktop';
import type {
  ArtifactContentResponse,
  ArtifactDateFilter,
  ArtifactKind,
  ArtifactRecord,
  LibraryCommand,
  LibraryEvent,
  LibrarySnapshot,
  LibraryUserProfile,
  MemoryEntry,
  MemoryGroupTarget,
  MemoryHeaderPreview,
  MemoryImportSource,
  MemoryKind,
  MemoryScope,
  MemoryStatus,
  ProviderKind,
} from '@droidex/protocol';

const DEFAULT_TIMEOUT_MS = 12_000;

interface BridgeHttpInfo {
  port: number;
  token: string;
}

let cachedHttpInfo: BridgeHttpInfo | null = null;
let inflightHttpInfo: Promise<BridgeHttpInfo> | null = null;

export function clearCachedBridgeHttpInfo(): void {
  cachedHttpInfo = null;
  inflightHttpInfo = null;
}

export async function loadBridgeHttpInfo(): Promise<BridgeHttpInfo> {
  if (cachedHttpInfo) return cachedHttpInfo;
  inflightHttpInfo ??= getBridgeInfo()
    .then((info) => {
      cachedHttpInfo = info;
      return info;
    })
    .finally(() => {
      inflightHttpInfo = null;
    });
  return inflightHttpInfo;
}

export function buildLibraryObjectUrl(
  info: BridgeHttpInfo,
  artifactId: string,
  options?: { version?: number; download?: boolean },
): string | null {
  if (!Number.isFinite(info.port) || info.port <= 0) return null;
  const params = new URLSearchParams();
  if (info.token) params.set('token', info.token);
  if (options?.version !== undefined) params.set('version', String(options.version));
  if (options?.download) params.set('download', '1');
  const query = params.toString();
  return `http://127.0.0.1:${String(info.port)}/library/objects/${encodeURIComponent(artifactId)}${query ? `?${query}` : ''}`;
}

function requestLibrary<TResult>(
  buildCommand: (requestId: string) => LibraryCommand,
  matchEvent: (event: LibraryEvent, requestId: string) => { matched: true; value: TResult } | null,
  timeoutMessage: string,
  timeoutMs = DEFAULT_TIMEOUT_MS,
): Promise<TResult> {
  const requestId = crypto.randomUUID();
  const command = buildCommand(requestId);
  return new Promise<TResult>((resolve, reject) => {
    const finish = (fn: () => void) => {
      globalThis.clearTimeout(timer);
      unsubscribe();
      fn();
    };
    const timer = globalThis.setTimeout(() => {
      finish(() => {
        reject(new Error(timeoutMessage));
      });
    }, timeoutMs);

    const unsubscribe = bridge.subscribe((event) => {
      if (
        event.type === 'error' &&
        event.code === 'bridge.unsupported_command' &&
        event.requestId === requestId
      ) {
        finish(() => {
          reject(new Error(event.message));
        });
        return;
      }
      if (event.type === 'library.error' && event.requestId === requestId) {
        finish(() => {
          reject(new Error(event.message));
        });
        return;
      }
      if (!event.type.startsWith('library.')) return;
      const result = matchEvent(event as LibraryEvent, requestId);
      if (!result) return;
      finish(() => {
        resolve(result.value);
      });
    });

    bridge.send(command);
  });
}

export function fetchLibrarySnapshot(options?: {
  projectId?: string;
  workspaceKey?: string;
  provider?: ProviderKind;
}): Promise<LibrarySnapshot> {
  return requestLibrary(
    (requestId) => ({ type: 'library.snapshot', requestId, ...options }),
    (event, requestId) =>
      event.type === 'library.snapshot' && event.requestId === requestId
        ? { matched: true, value: event.snapshot }
        : null,
    'Timed out loading Library.',
  );
}

export function searchLibraryArtifacts(input: {
  query?: string;
  kind?: ArtifactKind;
  excludeKind?: ArtifactKind;
  projectId?: string;
  provider?: ProviderKind;
  dateRange?: ArtifactDateFilter;
  includeArchived?: boolean;
}): Promise<ArtifactRecord[]> {
  return requestLibrary(
    (requestId) => ({ type: 'library.artifact.search', requestId, ...input }),
    (event, requestId) =>
      event.type === 'library.artifact.search.result' && event.requestId === requestId
        ? { matched: true, value: event.artifacts }
        : null,
    'Timed out searching Library.',
  );
}

export function searchLibraryMemories(input: {
  query?: string;
  includeRetired?: boolean;
}): Promise<MemoryEntry[]> {
  return requestLibrary(
    (requestId) => ({ type: 'library.memory.search', requestId, ...input }),
    (event, requestId) =>
      event.type === 'library.memory.search.result' && event.requestId === requestId
        ? { matched: true, value: event.memories }
        : null,
    'Timed out searching Memory.',
  );
}

export function readLibraryArtifact(
  id: string,
  version?: number,
): Promise<ArtifactContentResponse> {
  return requestLibrary(
    (requestId) => ({ type: 'library.artifact.read', requestId, id, version }),
    (event, requestId) =>
      event.type === 'library.artifact.content' && event.requestId === requestId
        ? { matched: true, value: event.content }
        : null,
    'Timed out reading artifact.',
  );
}

export function createLibraryArtifact(input: {
  title: string;
  kind: ArtifactKind;
  content?: string;
  sourcePath?: string;
  mimeType?: string;
  tags?: string[];
  projectId?: string;
  projectTitle?: string;
  note?: string;
}): Promise<ArtifactRecord> {
  return requestLibrary(
    (requestId) => ({ type: 'library.artifact.create', requestId, ...input }),
    (event, requestId) =>
      event.type === 'library.artifact.created' && event.requestId === requestId
        ? { matched: true, value: event.artifact }
        : null,
    'Timed out creating artifact.',
  );
}

export function updateLibraryArtifact(input: {
  id: string;
  title?: string;
  content?: string;
  tags?: string[];
  pinned?: boolean;
  archived?: boolean;
  note?: string;
  restoreVersion?: number;
}): Promise<LibrarySnapshot> {
  return requestLibrary(
    (requestId) => ({ type: 'library.artifact.update', requestId, ...input }),
    (event, requestId) =>
      event.type === 'library.snapshot' && event.requestId === requestId
        ? { matched: true, value: event.snapshot }
        : null,
    'Timed out updating artifact.',
  );
}

export function deleteLibraryArtifact(id: string): Promise<LibrarySnapshot> {
  return requestLibrary(
    (requestId) => ({ type: 'library.artifact.delete', requestId, id }),
    (event, requestId) =>
      event.type === 'library.snapshot' && event.requestId === requestId
        ? { matched: true, value: event.snapshot }
        : null,
    'Timed out deleting artifact.',
  );
}

export function createLibraryMemory(input: {
  scope: MemoryScope;
  kind: MemoryKind;
  text: string;
  whenCondition?: string;
  topics?: string[];
  personal?: boolean;
  workspaceKey?: string;
  workspaceLabel?: string;
  projectId?: string;
  projectTitle?: string;
}): Promise<LibrarySnapshot> {
  return requestLibrary(
    (requestId) => ({ type: 'library.memory.create', requestId, ...input }),
    (event, requestId) =>
      event.type === 'library.snapshot' && event.requestId === requestId
        ? { matched: true, value: event.snapshot }
        : null,
    'Timed out saving memory.',
  );
}

export function updateLibraryMemory(input: {
  id: string;
  text?: string;
  scope?: MemoryScope;
  kind?: MemoryKind;
  whenCondition?: string | null;
  topics?: string[];
  personal?: boolean;
  status?: MemoryStatus;
  workspaceKey?: string | null;
  workspaceLabel?: string | null;
  projectId?: string | null;
  projectTitle?: string | null;
}): Promise<LibrarySnapshot> {
  return requestLibrary(
    (requestId) => ({ type: 'library.memory.update', requestId, ...input }),
    (event, requestId) =>
      event.type === 'library.snapshot' && event.requestId === requestId
        ? { matched: true, value: event.snapshot }
        : null,
    'Timed out updating memory.',
  );
}

export function deleteLibraryMemory(id: string): Promise<LibrarySnapshot> {
  return requestLibrary(
    (requestId) => ({ type: 'library.memory.delete', requestId, id }),
    (event, requestId) =>
      event.type === 'library.snapshot' && event.requestId === requestId
        ? { matched: true, value: event.snapshot }
        : null,
    'Timed out deleting memory.',
  );
}

export function undoAgentMemoryChange(id: string): Promise<LibrarySnapshot> {
  return requestLibrary(
    (requestId) => ({ type: 'library.memory.undoAgentChange', requestId, id }),
    (event, requestId) =>
      event.type === 'library.snapshot' && event.requestId === requestId
        ? { matched: true, value: event.snapshot }
        : null,
    'Timed out undoing the change.',
  );
}

export function configureMemoryTidy(input: {
  enabled: boolean;
  provider?: ProviderKind;
  modelId?: string;
}): Promise<LibrarySnapshot> {
  return requestLibrary(
    (requestId) => ({ type: 'library.memory.tidy.configure', requestId, ...input }),
    (event, requestId) =>
      event.type === 'library.snapshot' && event.requestId === requestId
        ? { matched: true, value: event.snapshot }
        : null,
    'Timed out saving the tidy-up setting.',
  );
}

export function runMemoryTidy(): Promise<LibrarySnapshot> {
  return requestLibrary(
    (requestId) => ({ type: 'library.memory.tidy.run', requestId }),
    (event, requestId) =>
      event.type === 'library.snapshot' && event.requestId === requestId
        ? { matched: true, value: event.snapshot }
        : null,
    'Timed out starting the tidy-up.',
    30_000,
  );
}
export function deleteLibraryMemoryGroup(target: MemoryGroupTarget): Promise<LibrarySnapshot> {
  return requestLibrary(
    (requestId) => ({ type: 'library.memory.deleteGroup', requestId, target }),
    (event, requestId) =>
      event.type === 'library.snapshot' && event.requestId === requestId
        ? { matched: true, value: event.snapshot }
        : null,
    'Timed out deleting memory section.',
  );
}

export function runLibraryBackfill(): Promise<{ artifactsAdded: number; memoriesAdded: number }> {
  return requestLibrary(
    (requestId) => ({ type: 'library.backfill.run', requestId }),
    (event, requestId) =>
      event.type === 'library.backfill.result' && event.requestId === requestId
        ? {
            matched: true,
            value: { artifactsAdded: event.artifactsAdded, memoriesAdded: event.memoriesAdded },
          }
        : null,
    'Timed out syncing workspace items.',
  );
}

export function fetchMemoryHeaderPreview(options?: {
  projectId?: string;
  workspaceKey?: string;
  provider?: ProviderKind;
}): Promise<MemoryHeaderPreview> {
  return requestLibrary(
    (requestId) => ({ type: 'library.memory.headerPreview', requestId, ...options }),
    (event, requestId) =>
      event.type === 'library.memory.headerPreview.result' && event.requestId === requestId
        ? { matched: true, value: event.preview }
        : null,
    'Timed out building header preview.',
  );
}

export function updateLibraryProfile(
  patch: Partial<Omit<LibraryUserProfile, 'updatedAt'>>,
): Promise<LibrarySnapshot> {
  return requestLibrary(
    (requestId) => ({ type: 'library.profile.update', requestId, patch }),
    (event, requestId) =>
      event.type === 'library.snapshot' && event.requestId === requestId
        ? { matched: true, value: event.snapshot }
        : null,
    'Timed out saving profile.',
  );
}

interface LibraryImportScanResponse {
  sources: MemoryImportSource[];
  totalBytes: number;
  maxAgentBytes: number;
}

export function scanLibraryImportSources(): Promise<LibraryImportScanResponse> {
  return requestLibrary(
    (requestId) => ({ type: 'library.import.scan', requestId }),
    (event, requestId) =>
      event.type === 'library.import.sources' && event.requestId === requestId
        ? {
            matched: true,
            value: {
              sources: event.sources,
              totalBytes: event.totalBytes,
              maxAgentBytes: event.maxAgentBytes,
            },
          }
        : null,
    'Timed out scanning harness memory files.',
  );
}

interface LibraryImportRunResponse {
  importedCount: number;
  skippedDuplicateCount: number;
  replacedCount: number;
  sessionId?: string;
  message?: string;
}

export function runLibraryImport(input: {
  sourcePaths: string[];
  mode: 'local' | 'agent';
  provider?: ProviderKind;
  modelId?: string;
  cwd?: string;
}): Promise<LibraryImportRunResponse> {
  return requestLibrary(
    (requestId) => ({ type: 'library.import.run', requestId, ...input }),
    (event, requestId) =>
      event.type === 'library.import.result' && event.requestId === requestId
        ? {
            matched: true,
            value: {
              importedCount: event.importedCount,
              skippedDuplicateCount: event.skippedDuplicateCount,
              replacedCount: event.replacedCount,
              sessionId: event.sessionId,
              message: event.message,
            },
          }
        : null,
    'Timed out importing memory.',
    30_000,
  );
}

export function installDroidexMemorySkill(): Promise<{ path: string; created: boolean }> {
  return requestLibrary(
    (requestId) => ({ type: 'library.skill.install', requestId }),
    (event, requestId) =>
      event.type === 'library.skill.installed' && event.requestId === requestId
        ? { matched: true, value: { path: event.path, created: event.created } }
        : null,
    'Timed out installing memory skill.',
  );
}
