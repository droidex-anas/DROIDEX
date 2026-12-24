import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { droidexHistoryDir } from '../droidexPaths.js';

import type * as Protocol from '@droidex/protocol';
import type { SessionFileChange, SessionFileNativeBinding } from '../sessionFileCache.js';
import type { SessionManagerDependencies } from '../SessionManager.js';
import {
  applyCachedSummary,
  createHistorySessionFileCache,
  HistoryIndex,
  SESSION_INDEX_FILENAME,
  type HistoricalSession,
  type PersistedChildSession,
} from '../history.js';
import { ensureCanonicalHistorySchema } from '../historySchema.js';
import type { HistoricalSummaryFilter } from '../historySummaryFilter.js';
import type { RecordedCall } from './fakeFactoryRuntime.js';
import { providerSessionJsonl } from './providerSessionFixtures.js';

function reconcileTestSessionFiles(extraOwnedProviderIds?: Iterable<string>): {
  sessions: HistoricalSession[];
  nativeBindings: Map<string, SessionFileNativeBinding>;
} {
  const db = new DatabaseSync(':memory:');
  const index = new HistoryIndex();
  const extraIds = extraOwnedProviderIds ? [...extraOwnedProviderIds].filter(Boolean) : [];
  const diskCanonical = new DatabaseSync(path.join(droidexHistoryDir(), SESSION_INDEX_FILENAME), {
    readOnly: true,
  });
  let canonical = diskCanonical;
  try {
    if (extraIds.length > 0) {
      canonical = new DatabaseSync(':memory:');
      ensureCanonicalHistorySchema(canonical);
      const insertApp = canonical.prepare(
        "INSERT OR IGNORE INTO app_sessions (app_session_id, provider_session_id, session_purpose, interaction_mode, title, updated_at) VALUES (?, ?, 'chat', 'auto', '', 0)",
      );
      for (const row of diskCanonical
        .prepare('SELECT app_session_id, provider_session_id FROM app_sessions')
        .all() as { app_session_id?: string; provider_session_id?: string }[]) {
        if (row.app_session_id && row.provider_session_id) {
          insertApp.run(row.app_session_id, row.provider_session_id);
        }
      }
      for (const id of extraIds) insertApp.run(id, id);
      const insertChild = canonical.prepare(
        'INSERT OR IGNORE INTO child_sessions (parent_app_session_id, child_session_id, provider_session_id, role, status, updated_at) VALUES (?, ?, ?, ?, ?, 0)',
      );
      for (const row of diskCanonical
        .prepare(
          'SELECT parent_app_session_id, child_session_id, provider_session_id FROM child_sessions',
        )
        .all() as {
        parent_app_session_id?: string;
        child_session_id?: string;
        provider_session_id?: string;
      }[]) {
        if (row.parent_app_session_id && row.child_session_id && row.provider_session_id) {
          insertChild.run(
            row.parent_app_session_id,
            row.child_session_id,
            row.provider_session_id,
            'worker',
            'completed',
          );
        }
      }
    }
    const cache = createHistorySessionFileCache(db, canonical);
    cache.reconcileChanges();
    index.replaceSessionFileSnapshot(cache.snapshot());
    return {
      sessions: index.listHistoricalSessions(),
      nativeBindings: index.sessionNativeBindings(),
    };
  } finally {
    if (canonical !== diskCanonical) canonical.close();
    diskCanonical.close();
    index.close();
    db.close();
  }
}

export function reconciledHistorySessions(): HistoricalSession[] {
  return reconcileTestSessionFiles().sessions;
}

type SessionHistoryDependencies = SessionManagerDependencies['history'];

type PersistedSummaryPatch = Pick<
  Protocol.SessionSummary,
  | 'appSessionId'
  | 'droidProfile'
  | 'projectTools'
  | 'providerSessionId'
  | 'compactedFromProviderSessionIds'
  | 'sessionPurpose'
  | 'interactionMode'
  | 'title'
  | 'cwd'
  | 'workspaceKind'
  | 'modelId'
  | 'reasoningEffort'
  | 'fastMode'
  | 'compactionModel'
  | 'workerModelId'
  | 'workerReasoningEffort'
  | 'validatorModelId'
  | 'validatorReasoningEffort'
  | 'autonomy'
  | 'tokensIn'
  | 'tokensOut'
  | 'contextTokens'
  | 'contextRemainingTokens'
  | 'contextAccuracy'
  | 'contextUpdatedAt'
  | 'maxContextTokens'
  | 'autoCompactions'
  | 'updatedAt'
>;

export class FakeHistoryIndex implements SessionHistoryDependencies {
  nextCloseError?: Error;
  nextSyncError?: Error;
  /** Set by a test that looks at what suggested tasks read. */
  openTasks?: SessionHistoryDependencies['openTasks'];
  recordEventErrorForText?: { text: string; error: Error };
  private readonly summariesByAppId = new Map<string, PersistedSummaryPatch>();
  private readonly childrenByParent = new Map<string, Map<string, PersistedChildSession>>();
  private readonly launchSettingsByProvider = new Map<
    string,
    Pick<Protocol.FactoryDefaultSettings, 'modelId' | 'reasoningEffort'>
  >();
  private reconciledNativeBindings = new Map<string, SessionFileNativeBinding>();

  constructor(private readonly calls: RecordedCall[]) {}

  syncSummaries(summaries: Protocol.SessionSummary[]): boolean | undefined {
    const error = this.nextSyncError;
    delete this.nextSyncError;
    if (error) throw error;
    this.seedSummaries(summaries);
    this.calls.push({ target: 'history', method: 'syncSummaries', args: [summaries] });
    return undefined;
  }

  seedSummaries(summaries: Protocol.SessionSummary[]): void {
    for (const summary of summaries) {
      const patch = materializePersistedSummaryPatch(summary);
      this.summariesByAppId.set(patch.appSessionId, patch);
    }
  }

  seedChildSessions(children: PersistedChildSession[]): void {
    for (const child of children) this.upsertChildSession(child);
  }

  seedSessionLaunchSettings(
    providerSessionId: string,
    settings: Pick<Protocol.FactoryDefaultSettings, 'modelId' | 'reasoningEffort'>,
  ): void {
    this.launchSettingsByProvider.set(providerSessionId, structuredClone(settings));
  }

  sessionLaunchSettings(
    providerSessionId: string,
  ): Pick<Protocol.FactoryDefaultSettings, 'modelId' | 'reasoningEffort'> | undefined {
    const settings = this.launchSettingsByProvider.get(providerSessionId);
    return settings ? structuredClone(settings) : undefined;
  }

  summaryPatchesAndHidden(): {
    patches: Map<string, Partial<Protocol.SessionSummary>>;
    hiddenProviderSessionIds: Set<string>;
  } {
    const patches = new Map<string, Partial<Protocol.SessionSummary>>();
    const hiddenProviderSessionIds = new Set<string>();
    for (const patch of this.summariesByAppId.values()) {
      patches.set(patch.appSessionId, patch);
      patches.set(patch.providerSessionId ?? patch.appSessionId, patch);
      for (const providerSessionId of patch.compactedFromProviderSessionIds ?? []) {
        if (providerSessionId && providerSessionId !== patch.appSessionId)
          hiddenProviderSessionIds.add(providerSessionId);
      }
    }
    return { patches, hiddenProviderSessionIds };
  }

  appSessionIds(): string[] {
    return [...this.summariesByAppId.keys()].sort();
  }

  private ownedProviderSessionIds(): Set<string> {
    const ids = new Set<string>();
    for (const patch of this.summariesByAppId.values()) {
      if (patch.appSessionId) ids.add(patch.appSessionId);
      if (patch.providerSessionId) ids.add(patch.providerSessionId);
      for (const prev of patch.compactedFromProviderSessionIds ?? []) {
        if (prev) ids.add(prev);
      }
    }
    for (const children of this.childrenByParent.values()) {
      for (const child of children.values()) {
        if (child.providerSessionId) ids.add(child.providerSessionId);
        for (const prev of child.previousProviderSessionIds ?? []) {
          if (prev) ids.add(prev);
        }
      }
    }
    return ids;
  }

  // Apply the fake's in-memory patches before workspace filtering, just as
  // production applies its persisted patches before filtering cached rows.
  sessionNativeBindings(): Map<string, SessionFileNativeBinding> {
    return new Map(this.reconciledNativeBindings);
  }

  listHistoricalSessions(options: HistoricalSummaryFilter = {}): HistoricalSession[] {
    const { sessions: rows, nativeBindings } = reconcileTestSessionFiles(
      this.ownedProviderSessionIds(),
    );
    this.reconciledNativeBindings = nativeBindings;
    if (!options.workspaceCwds && options.includePlainChats === undefined) return rows;
    const { patches } = this.summaryPatchesAndHidden();
    const workspaceCwds = new Set(options.workspaceCwds ?? []);
    return rows
      .map((row) => applyCachedSummary(row.summary, patches))
      .filter((summary) =>
        summary.cwd ? workspaceCwds.has(summary.cwd) : Boolean(options.includePlainChats),
      )
      .map((summary) => ({ summary, progress: [] }));
  }

  // The fake does not scan transcripts; tests that exercise the
  // sessions.search command seed the results they expect back.
  nextSearchResults: Protocol.SessionSearchResult[] = [];
  nextIndexingIncomplete = false;
  lastSearchQuery: string | null = null;

  // Mirrors the production contract: records the query for assertions and
  // returns nothing once the scan has been superseded.
  searchSessions(query?: string, isStale?: () => boolean): Promise<Protocol.HistorySearchReply> {
    this.lastSearchQuery = query ?? null;
    return Promise.resolve({
      results: isStale?.() ? [] : this.nextSearchResults,
      indexingIncomplete: this.nextIndexingIncomplete,
    });
  }

  readonly indexingIdleStates: boolean[] = [];

  setIndexingIdle(isIdle: boolean): Promise<void> {
    this.indexingIdleStates.push(isIdle);
    return Promise.resolve();
  }

  // The fake has no SQLite cache. Reconciles are counted no-ops because its
  // listHistoricalSessions implementation already scans the test directory.
  // Counters stay out of the recorded-call log so strict call-sequence
  // assertions are unaffected by the boot reconcile. Tests may set a nonzero
  // sessionFileCacheSize to characterize a previously populated cache.
  fullReconcileCalls = 0;
  readonly targetedReconcileCalls: SessionFileChange[][] = [];
  sessionFileCacheSize = 0;
  // When set, the next full reconcile throws it once, so tests can exercise
  // the boot gate's resilience to a failed reconcile.
  failNextReconcile: Error | null = null;
  failNextTargetedReconcile: Error | null = null;

  reconcileSessionFiles(): Promise<number> {
    this.fullReconcileCalls += 1;
    const failure = this.failNextReconcile;
    this.failNextReconcile = null;
    if (failure) return Promise.reject(failure);
    return Promise.resolve(0);
  }

  reconcileSessionFilePaths(changes: SessionFileChange[]): Promise<number> {
    this.targetedReconcileCalls.push(changes);
    const failure = this.failNextTargetedReconcile;
    this.failNextTargetedReconcile = null;
    if (failure) return Promise.reject(failure);
    return Promise.resolve(0);
  }

  upsertChildSession(child: PersistedChildSession): boolean | undefined {
    const children =
      this.childrenByParent.get(child.parentAppSessionId) ??
      new Map<string, PersistedChildSession>();
    children.set(child.childSessionId, structuredClone(child));
    this.childrenByParent.set(child.parentAppSessionId, children);
    this.calls.push({
      target: 'history',
      method: 'upsertChildSession',
      args: [child],
    });
    return undefined;
  }

  childSessions(parentAppSessionId: string): PersistedChildSession[] {
    return [...(this.childrenByParent.get(parentAppSessionId)?.values() ?? [])].map((child) =>
      structuredClone(child),
    );
  }

  childSession(
    parentAppSessionId: string,
    childSessionId: string,
  ): PersistedChildSession | undefined {
    const child = this.childrenByParent.get(parentAppSessionId)?.get(childSessionId);
    return child ? structuredClone(child) : undefined;
  }

  recordEvent(event: unknown): void {
    const failure = this.recordEventErrorForText;
    if (
      failure &&
      typeof event === 'object' &&
      event !== null &&
      'text' in event &&
      event.text === failure.text
    ) {
      delete this.recordEventErrorForText;
      throw failure.error;
    }
    this.calls.push({ target: 'history', method: 'recordEvent', args: [event] });
  }

  close(): void {
    this.calls.push({ target: 'cleanup', method: 'history.close', args: [] });
    const error = this.nextCloseError;
    delete this.nextCloseError;
    if (error) throw error;
  }
}

export function writeProviderConversation(
  home: string,
  sessionId: string,
  sessionTitle: string,
): void {
  const file = path.join(home, '.factory', 'sessions', `${sessionId}.jsonl`);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(
    file,
    providerSessionJsonl({ type: 'session_start', sessionId, sessionTitle, cwd: '' }),
  );
}

function materializePersistedSummaryPatch(summary: Protocol.SessionSummary): PersistedSummaryPatch {
  return {
    appSessionId: summary.appSessionId,
    ...(summary.droidProfile ? { droidProfile: summary.droidProfile } : {}),
    ...whenDefined(summary.projectTools, (projectTools) => ({ projectTools })),
    providerSessionId: summary.providerSessionId ?? summary.appSessionId,
    compactedFromProviderSessionIds: [...(summary.compactedFromProviderSessionIds ?? [])],
    sessionPurpose: summary.sessionPurpose,
    interactionMode: summary.interactionMode,
    title: summary.title,
    cwd: summary.cwd,
    ...whenDefined(summary.workspaceKind, (workspaceKind) => ({ workspaceKind })),
    ...whenDefined(summary.modelId, (modelId) => ({ modelId })),
    ...whenDefined(summary.reasoningEffort, (reasoningEffort) => ({ reasoningEffort })),
    ...whenDefined(summary.fastMode, (fastMode) => ({ fastMode })),
    ...whenDefined(summary.compactionModel, (compactionModel) => ({ compactionModel })),
    ...whenDefined(summary.workerModelId, (workerModelId) => ({ workerModelId })),
    ...whenDefined(summary.workerReasoningEffort, (workerReasoningEffort) => ({
      workerReasoningEffort,
    })),
    ...whenDefined(summary.validatorModelId, (validatorModelId) => ({ validatorModelId })),
    ...whenDefined(summary.validatorReasoningEffort, (validatorReasoningEffort) => ({
      validatorReasoningEffort,
    })),
    autonomy: summary.autonomy,
    tokensIn: summary.tokensIn,
    tokensOut: summary.tokensOut,
    contextTokens: summary.contextTokens,
    ...whenDefined(summary.contextRemainingTokens, (contextRemainingTokens) => ({
      contextRemainingTokens,
    })),
    ...whenDefined(summary.contextAccuracy, (contextAccuracy) => ({ contextAccuracy })),
    ...whenDefined(summary.contextUpdatedAt, (contextUpdatedAt) => ({ contextUpdatedAt })),
    ...whenDefined(summary.maxContextTokens, (maxContextTokens) => ({ maxContextTokens })),
    ...whenDefined(summary.autoCompactions, (autoCompactions) => ({ autoCompactions })),
    updatedAt: summary.updatedAt,
  };
}

function whenDefined<T>(value: T | undefined, property: (value: T) => object): object {
  return value === undefined ? {} : property(value);
}
