import { dirname, join } from 'node:path';

import { droidexHistoryDir } from './droidexPaths.js';

import {
  HistoryIndex,
  SESSION_INDEX_FILENAME,
  applyCachedSummary,
  type FactoryDefaults,
  type HistoricalSession,
  type PersistedChildSession,
} from './history.js';
import type { HistoricalSummaryFilter } from './historySummaryFilter.js';
import { HistoryDurabilityPolicy } from './HistoryDurabilityPolicy.js';
import { HistoryPersistenceQueue } from './HistoryPersistenceQueue.js';
import {
  HistoryWorkerClient,
  type HistoryPersistenceClient,
  type HistorySearchClient,
} from './HistoryWorkerClient.js';
import type { HistoryPersistenceBatch } from './historyPersistenceProtocol.js';
import {
  copyPersistenceChild,
  copyPersistenceSummary,
  persistenceChildKey,
  persistenceChildKeyPrefix,
} from './historyPersistenceQueueValues.js';
import {
  HistorySearchUnavailableError,
  isHistorySearchUnavailableError,
} from './historySearchSchema.js';
import { PersistenceDirtyMarker, persistenceDirtyMarkerPath } from './persistenceDirtyMarker.js';
import type {
  HistorySearchReply,
  PersistenceRecovery,
  SessionSearchResult,
  SessionSummary,
  TranscriptEvent,
} from '@droidex/protocol';
import type { SessionFileChange, SessionFileReconciliation } from './sessionFileCache.js';
import type { TaskLedgerReply, TaskLedgerRequest } from './suggestions/tasks/TaskLedger.js';
import type { TypedMessagesReply, TypedPromptsOf } from './suggestions/tasks/typedMessages.js';
import { hotPathMetrics } from './telemetry/hotPathMetrics.js';

export interface HistoryPersistenceOptions {
  persistenceClient?: HistoryPersistenceClient;
  searchClient?: HistorySearchClient;
  createSearchClient?: () => HistorySearchClient;
  onStatusChanged?: (status: HistoryPersistenceStatus) => void;
}

export type HistoryPersistenceStatus =
  | { state: 'healthy' }
  | { state: 'degraded'; message: string }
  | { state: 'unavailable'; message: string }
  | { state: 'search_unavailable'; message: string };

export class HistoryPersistence {
  private readonly index: HistoryIndex | null = null;
  private readonly persistenceQueue: HistoryPersistenceQueue | null = null;
  private readonly startupError: Error | null = null;
  private searchClient: HistorySearchClient | null;
  private readonly createSearchClient: () => HistorySearchClient;
  private readonly onStatusChanged: HistoryPersistenceOptions['onStatusChanged'];
  private readonly runtimeSummaries = new Map<string, SessionSummary>();
  private readonly runtimeChildren = new Map<string, PersistedChildSession>();
  private readonly durability = new HistoryDurabilityPolicy();
  private readonly dirtyMarker: PersistenceDirtyMarker;
  private historyRevision = 0;
  private lastFailureLogAt = 0;
  private indexingIdle = false;
  // Durability asked for while a boundary is in flight was not in that
  // boundary's snapshot, so the boundary takes one more pass. Ordinary output
  // never sets it: a boundary must not wait for every chat to go quiet.
  private anotherPass = false;
  private boundary: Promise<void> | null = null;
  private closed = false;
  private degraded = false;
  onDurable: (() => void) | undefined;
  private closing: Promise<void> | null = null;
  private searchUnavailable: Error | null = null;
  private searchUnavailableReported = false;
  private prunedOutsideDroidCount = 0;
  private ownedChildProviderIds: Set<string> | null = null;

  constructor(options: HistoryPersistenceOptions = {}) {
    if (options.searchClient && options.createSearchClient) {
      throw new Error('Provide either a history search client or a search client factory.');
    }
    const dbPath = join(droidexHistoryDir(), SESSION_INDEX_FILENAME);
    this.searchClient = options.searchClient ?? null;
    this.createSearchClient =
      options.createSearchClient ??
      (() => new HistoryWorkerClient({ workerData: { dbPath, lane: 'search' } }));
    this.onStatusChanged = options.onStatusChanged;
    this.dirtyMarker = new PersistenceDirtyMarker(persistenceDirtyMarkerPath(dirname(dbPath)));
    try {
      this.index = new HistoryIndex();
    } catch (error) {
      this.startupError = asError(error);
      console.error('Canonical history failed to open; history is disabled until restart:', error);
      // The composition root must finish before its event callback can run.
      queueMicrotask(() => {
        this.onStatusChanged?.({ state: 'unavailable', message: asError(error).message });
      });
      return;
    }
    this.persistenceQueue = new HistoryPersistenceQueue({
      dbPath,
      dirtyMarker: this.dirtyMarker,
      ...(options.persistenceClient ? { client: options.persistenceClient } : {}),
      onCommitted: (batch, result) => {
        try {
          if (result.initializationMs !== undefined) {
            hotPathMetrics.recordPersistenceStartup(result.initializationMs);
          }
          hotPathMetrics.recordPersist(
            result.durationMs,
            result.eventsWritten + result.summariesWritten + result.childrenWritten,
          );
        } catch (error) {
          console.error('History persistence metrics failed:', error);
        }
        this.noteCommitted(batch);
      },
      onFailure: (error) => {
        this.degraded = true;
        hotPathMetrics.recordPersistenceFailure();
        options.onStatusChanged?.({ state: 'degraded', message: error.message });
        const now = Date.now();
        if (now - this.lastFailureLogAt < 5_000) return;
        this.lastFailureLogAt = now;
        console.error(`History persistence worker failed: ${error.message}`);
      },
      onRecovered: () => {
        if (this.durability.isBlocked && !this.boundary && !this.closed) {
          void this.flush().catch(() => undefined);
        } else if (!this.durability.isBlocked) this.reportRecovery();
      },
    });
  }

  get sessionFileCacheSize(): number {
    return this.index?.sessionFileCacheSize ?? 0;
  }

  private get core(): HistoryIndex {
    if (!this.index) throw this.startupError ?? new Error('Canonical history is unavailable.');
    return this.index;
  }

  private get queue(): HistoryPersistenceQueue {
    if (!this.persistenceQueue) {
      throw this.startupError ?? new Error('Canonical history is unavailable.');
    }
    return this.persistenceQueue;
  }

  get revision(): number {
    return this.historyRevision;
  }

  persistenceRecovery(): PersistenceRecovery {
    const recovery = this.dirtyMarker.recovery();
    if (this.searchUnavailable) recovery.searchUnavailableReason = this.searchUnavailable.message;
    if (!this.startupError) return recovery;
    return { ...recovery, durable: false, unavailableReason: this.startupError.message };
  }

  sessionLaunchSettings(
    providerSessionId: string,
  ): Pick<FactoryDefaults, 'modelId' | 'reasoningEffort'> | undefined {
    return this.core.sessionLaunchSettings(providerSessionId);
  }

  sessionNativeBindings(): ReturnType<HistoryIndex['sessionNativeBindings']> {
    return this.core.sessionNativeBindings();
  }

  listHistoricalSessions(options: HistoricalSummaryFilter = {}): HistoricalSession[] {
    const patches = new Map<string, Partial<SessionSummary>>();
    const hidden = new Set<string>();
    overlayRuntimeSummaries(this.runtimeSummaries.values(), patches, hidden);
    return this.core
      .listHistoricalSessions(options)
      .map((historical) => ({
        ...historical,
        summary: applyCachedSummary(historical.summary, patches),
      }))
      .filter((historical) => {
        const providerSessionId =
          historical.summary.providerSessionId ?? historical.summary.appSessionId;
        return !hidden.has(providerSessionId);
      });
  }

  appSessionIds(): string[] {
    return this.core.appSessionIds();
  }

  async searchSessions(
    query: string,
    isStale?: () => boolean,
    minTs?: number,
    hidden: readonly string[] = [],
  ): Promise<HistorySearchReply> {
    this.pauseBackgroundIndexing();
    if (isStale?.()) return { results: [], indexingIncomplete: false };
    const runtimeAliases = searchAliases(this.runtimeSummaries.values());
    const reply = await this.withSearchClient((client) => client.search(query, minTs, hidden));
    if (isStale?.()) return { results: [], indexingIncomplete: reply.indexingIncomplete };
    for (const [providerSessionId, appSessionId] of searchAliases(this.runtimeSummaries.values())) {
      runtimeAliases.set(providerSessionId, appSessionId);
    }
    return {
      results: applySearchAliases(reply.results, runtimeAliases),
      indexingIncomplete: reply.indexingIncomplete,
    };
  }

  /** Null when search storage cannot open, which leaves nothing to read them from. */
  async openTasks(request: TaskLedgerRequest): Promise<TaskLedgerReply | null> {
    return this.readIndexed((client) => client.openTasks(request));
  }

  async typedMessages(chats: TypedPromptsOf[]): Promise<TypedMessagesReply | null> {
    return this.readIndexed((client) => client.typedMessages(chats));
  }

  async forgetTasks(): Promise<void> {
    await this.readIndexed((client) => client.forgetTasks());
  }

  private async readIndexed<T>(
    operation: (client: HistorySearchClient) => Promise<T>,
  ): Promise<T | null> {
    try {
      return await this.withSearchClient(operation);
    } catch (error) {
      if (isHistorySearchUnavailableError(error)) return null;
      throw error;
    }
  }

  async setIndexingIdle(isIdle: boolean): Promise<void> {
    this.indexingIdle = isIdle && !this.durability.hasActiveWork();
    if (!this.searchClient || this.searchUnavailable) return;
    try {
      await this.searchClient.setIndexingIdle(this.indexingIdle);
    } catch (error) {
      if (!isHistorySearchUnavailableError(error)) throw error;
      this.noteSearchUnavailable(asError(error));
    }
  }

  async reconcileSessionFiles(): Promise<number> {
    await this.queue.drain();
    return await this.applySearchReconciliation(
      await this.getSearchClient().reconcileSessionFiles(),
    );
  }

  async reconcileSessionFilePaths(changes: SessionFileChange[]): Promise<number> {
    await this.queue.drain();
    return await this.applySearchReconciliation(
      await this.getSearchClient().reconcileSessionFilePaths(changes),
    );
  }

  syncSummaries(summaries: SessionSummary[]): boolean {
    if (this.closed) throw new Error('History persistence is closed.');
    if (summaries.some((summary) => summary.streaming)) this.pauseBackgroundIndexing();
    const copies = this.queue.enqueueSummaries(summaries);
    for (const summary of copies) {
      this.runtimeSummaries.set(summary.appSessionId, summary);
    }
    const decision = this.durability.acceptSummaries(copies);
    if (decision.needsDurability) this.extendBoundary();
    if (this.durability.isBlocked) return !decision.holdWhileBlocked;
    return decision.needsDurability ? this.requestDurability() : true;
  }

  summaryPatchesAndHidden(): {
    patches: Map<string, Partial<SessionSummary>>;
    hiddenProviderSessionIds: Set<string>;
  } {
    const { patches, hiddenProviderSessionIds } = this.core.summaryPatchesAndHidden();
    overlayRuntimeSummaries(this.runtimeSummaries.values(), patches, hiddenProviderSessionIds);
    return { patches, hiddenProviderSessionIds };
  }

  durableSessionIds(): ReadonlySet<string> {
    const ids = new Set<string>();
    for (const id of this.core.appSessionIds()) {
      if (!this.durability.isSummaryPendingDurability(id)) ids.add(id);
    }
    return ids;
  }

  recordEvent(event: TranscriptEvent): void {
    if (this.closed) throw new Error('History persistence is closed.');
    this.pauseBackgroundIndexing();
    if (event.kind !== 'compaction') return;
    this.queue.enqueueEvent(event);
    this.extendBoundary();
    if (!this.durability.isBlocked) this.requestDurability();
  }

  upsertChildSession(child: PersistedChildSession): boolean {
    if (this.closed) throw new Error('History persistence is closed.');
    if (child.status === 'pending' || child.status === 'running') this.pauseBackgroundIndexing();
    const key = persistenceChildKey(child.parentAppSessionId, child.childSessionId);
    const copy = this.queue.enqueueChild(child);
    const decision = this.durability.acceptChild(copy);
    this.runtimeChildren.set(key, copy);
    if (this.ownedChildProviderIds) {
      if (copy.providerSessionId) this.ownedChildProviderIds.add(copy.providerSessionId);
      for (const prev of copy.previousProviderSessionIds ?? []) {
        this.ownedChildProviderIds.add(prev);
      }
    }
    if (decision.needsDurability) this.extendBoundary();
    if (this.durability.isBlocked) return !decision.holdWhileBlocked;
    return decision.needsDurability ? this.requestDurability() : true;
  }

  childSessions(parentAppSessionId: string): PersistedChildSession[] {
    const persisted = this.core.childSessions(parentAppSessionId);
    this.durability.observeChildren(persisted);
    const merged = new Map(persisted.map((child) => [child.childSessionId, child] as const));
    for (const child of this.runtimeChildren.values()) {
      if (child.parentAppSessionId === parentAppSessionId) {
        merged.set(child.childSessionId, copyPersistenceChild(child));
      }
    }
    return [...merged.values()].sort(
      (left, right) =>
        left.updatedAt - right.updatedAt || left.childSessionId.localeCompare(right.childSessionId),
    );
  }

  childSession(
    parentAppSessionId: string,
    childSessionId: string,
  ): PersistedChildSession | undefined {
    const live = this.runtimeChildren.get(persistenceChildKey(parentAppSessionId, childSessionId));
    if (live) return copyPersistenceChild(live);
    const persisted = this.core.childSession(parentAppSessionId, childSessionId);
    if (persisted) this.durability.observeChildren([persisted]);
    return persisted;
  }

  flush(): Promise<void> {
    if (this.closed) return Promise.reject(new Error('History persistence is closed.'));
    if (this.startupError) return Promise.reject(this.startupError);
    if (this.boundary) {
      this.extendBoundary();
      return this.boundary;
    }
    this.durability.holdUntilDurable();
    this.anotherPass = false;
    this.boundary = this.runBoundary().catch((error: unknown) => {
      this.boundary = null;
      throw error;
    });
    return this.boundary;
  }

  warmSearchWorker(): void {
    this.getSearchClient();
  }

  forgetSession(appSessionId: string): void {
    this.runtimeSummaries.delete(appSessionId);
    this.durability.forgetSession(appSessionId);
    const childPrefix = persistenceChildKeyPrefix(appSessionId);
    for (const key of this.runtimeChildren.keys()) {
      if (key.startsWith(childPrefix)) this.runtimeChildren.delete(key);
    }
  }

  close(): Promise<void> {
    this.closing ??= this.performClose();
    return this.closing;
  }

  private async performClose(): Promise<void> {
    this.closed = true;
    let persistenceError: Error | undefined;
    try {
      await this.boundary?.catch(() => undefined);
      await this.persistenceQueue?.close();
    } catch (error) {
      persistenceError = asError(error);
    } finally {
      try {
        await this.searchClient?.close();
      } catch (error) {
        persistenceError ??= asError(error);
      } finally {
        this.index?.close();
      }
    }
    if (persistenceError) throw persistenceError;
  }

  private noteCommitted(batch: HistoryPersistenceBatch): void {
    for (const summary of batch.summaries) {
      if (this.runtimeSummaries.get(summary.appSessionId) === summary) {
        this.runtimeSummaries.delete(summary.appSessionId);
      }
    }
    for (const child of batch.children) {
      const key = persistenceChildKey(child.parentAppSessionId, child.childSessionId);
      if (this.runtimeChildren.get(key) === child) this.runtimeChildren.delete(key);
    }
  }

  private getSearchClient(): HistorySearchClient {
    if (this.startupError) throw this.startupError;
    if (!this.searchClient) {
      this.searchClient = this.createSearchClient();
      if (this.indexingIdle) {
        void this.searchClient.setIndexingIdle(true).catch((error: unknown) => {
          console.error(`Could not start idle history search indexing: ${asError(error).message}`);
        });
      }
    }
    return this.searchClient;
  }

  private async withSearchClient<T>(
    operation: (client: HistorySearchClient) => Promise<T>,
  ): Promise<T> {
    if (this.searchUnavailable) throw this.searchUnavailable;
    try {
      return await operation(this.getSearchClient());
    } catch (error) {
      if (!isHistorySearchUnavailableError(error)) throw error;
      const unavailable = asError(error);
      this.noteSearchUnavailable(unavailable);
      throw unavailable;
    }
  }

  consumePrunedOutsideDroidCount(): number {
    const count = this.prunedOutsideDroidCount;
    this.prunedOutsideDroidCount = 0;
    return count;
  }

  ownsChildProviderSession(providerSessionId: string): boolean {
    if (!this.index) return false;
    if (!this.ownedChildProviderIds) {
      const ids = this.index.childProviderSessionIds();
      for (const child of this.runtimeChildren.values()) {
        if (child.providerSessionId) ids.add(child.providerSessionId);
        for (const prev of child.previousProviderSessionIds ?? []) ids.add(prev);
      }
      this.ownedChildProviderIds = ids;
    }
    return this.ownedChildProviderIds.has(providerSessionId);
  }

  private async applySearchReconciliation(result: SessionFileReconciliation): Promise<number> {
    if (result.searchUnavailableReason !== undefined) {
      this.noteSearchUnavailable(new HistorySearchUnavailableError(result.searchUnavailableReason));
    }
    if (result.prunedOutsideDroidCount) {
      this.prunedOutsideDroidCount += result.prunedOutsideDroidCount;
    }
    let changed = result.changed;
    if (!this.core.applySessionFileReconciliation(result)) {
      const snapshot = await this.getSearchClient().sessionFileSnapshot();
      if (this.core.replaceSessionFileSnapshot(snapshot)) changed = Math.max(1, changed);
    }
    if (changed > 0) {
      this.historyRevision += 1;
    }
    return changed;
  }

  private noteSearchUnavailable(error: Error): void {
    this.searchUnavailable = error;
    if (this.searchUnavailableReported) return;
    this.searchUnavailableReported = true;
    try {
      this.onStatusChanged?.({ state: 'search_unavailable', message: error.message });
    } catch (reportError) {
      console.error('History search unavailability reporting failed:', reportError);
    }
  }

  private pauseBackgroundIndexing(): void {
    if (!this.indexingIdle) return;
    this.indexingIdle = false;
    if (this.searchClient) {
      void this.searchClient.setIndexingIdle(false).catch((error: unknown) => {
        console.error(`Could not pause history search indexing: ${asError(error).message}`);
      });
    }
  }

  private async runBoundary(): Promise<void> {
    const startedAt = performance.now();
    try {
      await this.queue.flush();
      while (this.takeAnotherPass()) await this.queue.flush();
    } finally {
      hotPathMetrics.recordPersistenceBoundary(performance.now() - startedAt);
    }
    // Still the step that made the last check, so nothing can have asked for
    // durability between that check and this release.
    this.boundary = null;
    this.durability.noteDurable();
    this.reportRecovery();
    this.onDurable?.();
  }

  private extendBoundary(): void {
    if (this.boundary) this.anotherPass = true;
  }

  private takeAnotherPass(): boolean {
    const asked = this.anotherPass;
    this.anotherPass = false;
    return asked;
  }

  private reportRecovery(): void {
    if (!this.degraded) return;
    this.degraded = false;
    hotPathMetrics.recordPersistenceRecovery();
    this.onStatusChanged?.({ state: 'healthy' });
  }

  private requestDurability(): boolean {
    // Owners retain the current summary until the awaited boundary releases it.
    // The queue reports failures and retries accepted writes with bounded backoff.
    void this.flush().catch(() => undefined);
    return false;
  }
}

function searchAliases(summaries: Iterable<SessionSummary>): Map<string, string> {
  const aliases = new Map<string, string>();
  for (const summary of summaries) {
    aliases.set(summary.appSessionId, summary.appSessionId);
    if (summary.providerSessionId) {
      aliases.set(summary.providerSessionId, summary.appSessionId);
    }
    for (const providerSessionId of summary.compactedFromProviderSessionIds ?? []) {
      aliases.set(providerSessionId, summary.appSessionId);
    }
  }
  return aliases;
}

function applySearchAliases(
  results: SessionSearchResult[],
  aliases: ReadonlyMap<string, string>,
): SessionSearchResult[] {
  if (aliases.size === 0) return results;
  const merged = new Map<string, SessionSearchResult['matches']>();
  for (const result of results) {
    const appSessionId = aliases.get(result.appSessionId) ?? result.appSessionId;
    const matches = merged.get(appSessionId) ?? [];
    matches.push(...result.matches);
    merged.set(appSessionId, matches);
  }
  return [...merged].map(([appSessionId, matches]) => ({
    appSessionId,
    matches: matches.sort((left, right) => right.ts - left.ts).slice(0, 3),
  }));
}

function overlayRuntimeSummaries(
  summaries: Iterable<SessionSummary>,
  patches: Map<string, Partial<SessionSummary>>,
  hiddenProviderSessionIds: Set<string>,
): void {
  for (const summary of summaries) {
    const copy = copyPersistenceSummary(summary);
    patches.set(copy.appSessionId, copy);
    patches.set(copy.providerSessionId ?? copy.appSessionId, copy);
    for (const providerSessionId of copy.compactedFromProviderSessionIds ?? []) {
      patches.set(providerSessionId, copy);
      if (providerSessionId !== copy.appSessionId) hiddenProviderSessionIds.add(providerSessionId);
    }
  }
}

function asError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}
