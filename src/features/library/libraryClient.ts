import { bridge } from '../../lib/bridge';
import { getBridgeInfo } from '../../lib/desktop';
import type {
  ArtifactContentResponse,
  ArtifactUploads,
  ArtifactKind,
  ArtifactRecord,
  ArtifactSortBy,
  LibraryAttachmentCheckResult,
  LibraryAttachmentRef,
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
const MOUNTED_CHANGE_COALESCE_MS = 180;

interface BridgeHttpInfo {
  port: number;
  token: string;
}

let cachedHttpInfo: BridgeHttpInfo | null = null;
let inflightHttpInfo: Promise<BridgeHttpInfo> | null = null;
const httpInfoListeners = new Set<(info: BridgeHttpInfo | null) => void>();

let cachedSnapshot: LibrarySnapshot | null = null;
let cachedSnapshotStale = true;
let inflightDefaultSnapshot: Promise<LibrarySnapshot> | null = null;
let snapshotGeneration = 0;
let directSnapshotGeneration = 0;
let defaultSnapshotFetchSeq = 0;
let runtimeGeneration = 0;
let changeTimer: ReturnType<typeof globalThis.setTimeout> | null = null;
interface LibrarySnapshotSubscriber {
  onSnapshot: (snapshot: LibrarySnapshot | null) => void;
  onError?: (error: Error) => void;
}

let cacheSubscriptionsBound = false;
const snapshotListeners = new Set<LibrarySnapshotSubscriber>();

function notifyHttpInfoListeners(): void {
  for (const listener of httpInfoListeners) listener(cachedHttpInfo);
}

function notifySnapshotListeners(): void {
  for (const listener of snapshotListeners) listener.onSnapshot(cachedSnapshot);
}

function notifySnapshotErrorListeners(error: Error): void {
  for (const listener of snapshotListeners) listener.onError?.(error);
}

export function getCachedBridgeHttpInfo(): BridgeHttpInfo | null {
  return cachedHttpInfo;
}

export function subscribeBridgeHttpInfo(
  listener: (info: BridgeHttpInfo | null) => void,
): () => void {
  httpInfoListeners.add(listener);
  return () => {
    httpInfoListeners.delete(listener);
  };
}

function clearCachedBridgeHttpInfo(): void {
  cachedHttpInfo = null;
  inflightHttpInfo = null;
  notifyHttpInfoListeners();
}

export async function loadBridgeHttpInfo(): Promise<BridgeHttpInfo> {
  if (cachedHttpInfo) return cachedHttpInfo;
  if (!inflightHttpInfo) {
    const startedRuntime = runtimeGeneration;
    const promise = getBridgeInfo()
      .then((info) => {
        if (startedRuntime === runtimeGeneration) {
          cachedHttpInfo = info;
          notifyHttpInfoListeners();
        }
        return info;
      })
      .finally(() => {
        if (inflightHttpInfo === promise) inflightHttpInfo = null;
      });
    inflightHttpInfo = promise;
  }
  return inflightHttpInfo;
}

export function getCachedLibrarySnapshot(): LibrarySnapshot | null {
  return cachedSnapshot;
}

export function isLibrarySnapshotStale(): boolean {
  return cachedSnapshot === null || cachedSnapshotStale;
}

export function setCachedLibrarySnapshot(next: LibrarySnapshot): void {
  snapshotGeneration += 1;
  directSnapshotGeneration += 1;
  inflightDefaultSnapshot = null;
  cachedSnapshot = next;
  cachedSnapshotStale = false;
  notifySnapshotListeners();
}

function clearCachedLibrarySnapshot(): void {
  snapshotGeneration += 1;
  directSnapshotGeneration += 1;
  cachedSnapshot = null;
  cachedSnapshotStale = true;
  inflightDefaultSnapshot = null;
  notifySnapshotListeners();
}

export function subscribeLibrarySnapshot(
  listener: (snapshot: LibrarySnapshot | null) => void,
  onError?: (error: Error) => void,
): () => void {
  ensureLibraryCacheSubscriptions();
  const subscriber: LibrarySnapshotSubscriber = {
    onSnapshot: listener,
    ...(onError ? { onError } : {}),
  };
  snapshotListeners.add(subscriber);
  return () => {
    snapshotListeners.delete(subscriber);
  };
}

function ensureLibraryCacheSubscriptions(): void {
  if (cacheSubscriptionsBound) return;
  cacheSubscriptionsBound = true;
  bridge.subscribe((event) => {
    if (event.type !== 'library.changed') return;
    snapshotGeneration += 1;
    cachedSnapshotStale = true;
    if (snapshotListeners.size === 0) return;
    if (changeTimer) globalThis.clearTimeout(changeTimer);
    changeTimer = globalThis.setTimeout(() => {
      changeTimer = null;
      if (snapshotListeners.size === 0) return;
      if (!isLibrarySnapshotStale()) return;
      const startedGen = snapshotGeneration;
      const startedRuntime = runtimeGeneration;
      void fetchLibrarySnapshot().catch((cause: unknown) => {
        if (
          startedRuntime !== runtimeGeneration ||
          startedGen !== snapshotGeneration ||
          !isLibrarySnapshotStale()
        ) {
          return;
        }
        const error = cause instanceof Error ? cause : new Error('Could not load Library.');
        notifySnapshotErrorListeners(error);
      });
    }, MOUNTED_CHANGE_COALESCE_MS);
  });
  bridge.subscribeRuntimeReplaced(() => {
    runtimeGeneration += 1;
    if (changeTimer) {
      globalThis.clearTimeout(changeTimer);
      changeTimer = null;
    }
    clearCachedBridgeHttpInfo();
    clearCachedLibrarySnapshot();
    if (httpInfoListeners.size > 0) {
      void loadBridgeHttpInfo().catch(() => undefined);
    }
  });
}

export function prewarmLibrarySnapshot(): void {
  ensureLibraryCacheSubscriptions();
  if (!cachedHttpInfo) {
    void loadBridgeHttpInfo().catch(() => undefined);
  }
  if (isLibrarySnapshotStale()) {
    void fetchLibrarySnapshot().catch(() => undefined);
  }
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
  force?: boolean;
}): Promise<LibrarySnapshot> {
  const isDefault = !options?.projectId && !options?.workspaceKey && !options?.provider;
  if (isDefault) {
    ensureLibraryCacheSubscriptions();
    if (!options?.force && inflightDefaultSnapshot) return inflightDefaultSnapshot;
    const startedGen = snapshotGeneration;
    const startedDirectGen = directSnapshotGeneration;
    const startedFetchSeq = ++defaultSnapshotFetchSeq;
    const startedRuntime = runtimeGeneration;
    const promise = requestLibrary(
      (requestId) => ({ type: 'library.snapshot', requestId }),
      (event, requestId) =>
        event.type === 'library.snapshot' && event.requestId === requestId
          ? { matched: true, value: event.snapshot }
          : null,
      'Timed out loading Library.',
    )
      .then((snapshot) => {
        if (
          startedRuntime === runtimeGeneration &&
          startedDirectGen === directSnapshotGeneration &&
          startedFetchSeq === defaultSnapshotFetchSeq
        ) {
          cachedSnapshot = snapshot;
          cachedSnapshotStale = snapshotGeneration !== startedGen;
          notifySnapshotListeners();
          return snapshot;
        }
        return cachedSnapshot ?? snapshot;
      })
      .finally(() => {
        if (inflightDefaultSnapshot === promise) inflightDefaultSnapshot = null;
      });
    inflightDefaultSnapshot = promise;
    return promise;
  }
  return requestLibrary(
    (requestId) => ({
      type: 'library.snapshot',
      requestId,
      projectId: options.projectId,
      workspaceKey: options.workspaceKey,
      provider: options.provider,
    }),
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
  uploads?: ArtifactUploads;
  projectId?: string;
  tag?: string;
  sortBy?: ArtifactSortBy;
  limit?: number;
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

export async function verifyLibraryAttachmentsForSubmit(
  attachments: readonly LibraryAttachmentRef[],
): Promise<{ ok: true } | { ok: false; missingById: Map<string, string>; message: string }> {
  const checks = await resolveLibraryArtifacts(attachments);
  const missingById = new Map<string, string>();
  for (const check of checks) {
    if (!check.ok) missingById.set(check.artifactId, check.message);
  }
  if (missingById.size === 0) return { ok: true };
  const messages = Array.from(missingById.values());
  return {
    ok: false,
    missingById,
    message:
      messages.length === 1
        ? messages[0]
        : `${String(messages.length)} attached Library files are missing. Remove them to send.`,
  };
}

function resolveLibraryArtifacts(
  attachments: readonly LibraryAttachmentRef[],
): Promise<LibraryAttachmentCheckResult[]> {
  if (attachments.length === 0) return Promise.resolve([]);
  return requestLibrary(
    (requestId) => ({
      type: 'library.artifact.resolve',
      requestId,
      attachments: [...attachments],
    }),
    (event, requestId) =>
      event.type === 'library.artifact.resolve.result' && event.requestId === requestId
        ? { matched: true, value: event.results }
        : null,
    'Timed out verifying Library attachments.',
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
  baseVersion?: number;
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

export function configureMemoryLearning(enabled: boolean): Promise<LibrarySnapshot> {
  return requestLibrary(
    (requestId) => ({ type: 'library.memory.learning.configure', requestId, enabled }),
    (event, requestId) =>
      event.type === 'library.snapshot' && event.requestId === requestId
        ? { matched: true, value: event.snapshot }
        : null,
    'Timed out saving the setting.',
  );
}

export function answerMemorySuggestion(id: string, accept: boolean): Promise<LibrarySnapshot> {
  return requestLibrary(
    (requestId) => ({ type: 'library.memory.suggestion.answer', requestId, id, accept }),
    (event, requestId) =>
      event.type === 'library.snapshot' && event.requestId === requestId
        ? { matched: true, value: event.snapshot }
        : null,
    'Timed out saving your answer.',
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
