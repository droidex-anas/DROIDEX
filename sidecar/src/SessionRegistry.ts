import {
  applyCachedSummary,
  wasStartedByDroidex,
  type HistoricalSession,
  type HistoryIndex,
} from './history.js';
import { isAbsolute } from 'node:path';
import type { BridgeFeature, DroidProfile, SessionSummary } from '@droidex/protocol';
import type { NativeSessionLookup, NativeSessionLookupOptions } from './nativeSessionImport.js';
import {
  filterSessionListSummaries,
  type SessionListFilterOptions,
  type SessionListPage,
} from './sessionListFilter.js';
import { uniqueStrings } from './values.js';
import { canonicalPath, movedPath, pathWithin } from './filesystemPaths.js';
import { isBotSummary } from './ownedSession.js';
import type { SessionFileNativeBinding } from './sessionFileCache.js';
import type { SessionLineageStore } from './sessionLineage.js';

export interface RegisteredSession {
  summary: SessionSummary;
}

export function canOpenSessionInBackground(
  summary: SessionSummary,
  registry: Pick<SessionRegistry<RegisteredSession>, 'hasPersistedSession'>,
  lineage: SessionLineageStore,
): boolean {
  if (summary.provider !== 'droid') return true;
  // Only a local fork writes lineage; Droid can copy a creation tag on its own.
  if (lineage.project(summary).lineage) return true;
  return (
    registry.hasPersistedSession(summary.appSessionId) &&
    [
      summary.providerSessionId ?? summary.appSessionId,
      ...(summary.compactedFromProviderSessionIds ?? []),
    ].some(wasStartedByDroidex)
  );
}

// Fixed for the life of a session: its identities, and the provider binding
// chosen when it was created. A summary patch can never reach them.
type IdentityField =
  | 'appSessionId'
  | 'providerSessionId'
  | 'compactedFromProviderSessionIds'
  | 'missionId'
  | 'provider'
  | 'droidProfile';

export type SessionSummaryPatch = Omit<Partial<SessionSummary>, IdentityField>;

type RegistryHistory = Pick<HistoryIndex, 'summaryPatchesAndHidden'> & {
  syncSummaries(summaries: SessionSummary[]): boolean | undefined;
  durableSessionIds?: () => ReadonlySet<string>;
  sessionNativeBindings?: () => ReadonlyMap<string, SessionFileNativeBinding>;
  flush?: () => Promise<void>;
  forgetSession?: (appSessionId: string) => void;
  readonly revision?: number;
};

type SummaryLoader = (options?: SessionListFilterOptions) => HistoricalSession[];

export interface SessionRegistryDependencies {
  history: RegistryHistory;
  loadOrdinarySessions: SummaryLoader;
  loadMissionControlSessions: SummaryLoader;
  projectSummary: (summary: Readonly<SessionSummary>) => SessionSummary;
  onSummaryUpdated: (summary: SessionSummary) => void;
  onLiveProviderReplaced?: (providerSessionId: string) => void;
  onLiveSetChanged?: () => void;
  now: () => number;
}

export class SessionRegistry<TLive extends RegisteredSession> {
  private readonly sessions = new Map<string, TLive>();
  // Canonical stored-summary mutations read, persist, then publish; without
  // serialization a concurrent writer can persist a pre-reanchor cwd into the
  // same durability boundary and silently revert the move.
  private storedSummaryMutations: Promise<unknown> = Promise.resolve();
  private readonly pendingStrictWrites = new Map<string, SessionSummary>();
  private readonly publishedLiveSummaries = new Map<string, SessionSummary>();
  private readonly summariesAwaitingDurability = new Map<
    string,
    { liveSession: TLive; summary: SessionSummary }
  >();
  private readonly providerAliases = new Map<string, string>();
  private readonly historicalAliases = new Map<string, string>();
  private historicalSummaries = new Map<string, SessionSummary>();
  private ordinaryHistoricalSummaries = new Map<string, SessionSummary>();
  private historicalPatches = new Map<string, Partial<SessionSummary>>();
  private historicalNativeBindings: ReadonlyMap<string, SessionFileNativeBinding> = new Map();
  private historicalBotAliases = new Set<string>();
  private hiddenHistoricalProviderSessionIds = new Set<string>();
  private readonly unownedProjectThreads = new Map<string, SessionSummary>();
  private historicalRevision: number | undefined;
  private historicalLoaded = false;

  constructor(private readonly dependencies: SessionRegistryDependencies) {}

  private serializeStoredSummaryMutation<T>(mutation: () => Promise<T>): Promise<T> {
    const result = this.storedSummaryMutations.then(mutation, mutation);
    this.storedSummaryMutations = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  async register(liveSession: TLive, assertCurrent?: () => void): Promise<void> {
    // Runtime boundary guard: live session data can carry a child role even
    // though the type forbids it, so the narrow type alone is not sufficient.
    // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- Runtime validation despite the narrow declared type.
    if (liveSession.summary.role !== 'primary' && liveSession.summary.role !== 'user') {
      throw new Error('SessionRegistry accepts top-level sessions only.');
    }
    // The registry owns one filesystem spelling for every session path, so
    // workspace scoping and the renderer can compare cwd strings directly.
    const canonicalSummary = canonicalSessionCwd(liveSession.summary);
    const previous = this.sessions.get(liveSession.summary.appSessionId);
    await this.persistStrict(canonicalSummary);
    assertCurrent?.();
    if (this.sessions.get(liveSession.summary.appSessionId) !== previous) {
      throw new Error('Session changed while registration was awaiting history durability.');
    }
    liveSession.summary.cwd = canonicalSummary.cwd;
    if (previous) this.removeAliases(previous.summary);

    this.sessions.set(liveSession.summary.appSessionId, liveSession);
    this.publishedLiveSummaries.set(liveSession.summary.appSessionId, liveSession.summary);
    this.summariesAwaitingDurability.delete(liveSession.summary.appSessionId);
    this.indexAliases(liveSession.summary);
    this.dependencies.onLiveSetChanged?.();
  }

  getLive(id: string): TLive | undefined {
    const direct = this.sessions.get(id);
    if (direct) return direct;

    const appSessionId = this.providerAliases.get(id);
    return appSessionId ? this.sessions.get(appSessionId) : undefined;
  }

  // Gauge for hot-path metrics: live top-level sessions currently held.
  get liveCount(): number {
    return this.sessions.size;
  }

  isCurrentLiveProvider(providerSessionId: string): boolean {
    return this.getLive(providerSessionId)?.summary.providerSessionId === providerSessionId;
  }

  isOwnedProviderSession(providerSessionId: string): boolean {
    if (this.getLive(providerSessionId)) return true;
    this.ensureHistoricalSummaries();
    return (
      this.historicalPatches.has(providerSessionId) ||
      this.hiddenHistoricalProviderSessionIds.has(providerSessionId)
    );
  }

  getCanonicalSummary(id: string): SessionSummary | undefined {
    const summary = this.resolveCanonicalSummary(id);
    return summary ? copySummary(summary) : undefined;
  }

  hasPersistedSession(id: string): boolean {
    this.ensureHistoricalSummaries();
    return this.historicalPatches.has(id);
  }

  /** Whether canonical history marks `id` as Bot-owned, even without an admitted summary. */
  isPersistedBotSession(id: string): boolean {
    this.ensureHistoricalSummaries();
    return this.historicalBotAliases.has(id);
  }

  persistedBotAliases(): string[] {
    this.ensureHistoricalSummaries();
    return [...this.historicalBotAliases];
  }

  resolveSummary(id: string): SessionSummary | undefined {
    const summary = this.resolveCanonicalSummary(id);
    return summary ? this.project(summary) : undefined;
  }

  listSummaries(options: SessionListFilterOptions = {}): SessionListPage {
    const projected = [...this.mergeCanonicalSummaries().values()]
      .map((summary) => this.project(summary))
      .sort((left, right) => right.updatedAt - left.updatedAt);

    return filterSessionListSummaries(projected, options);
  }

  nativeSessionLookup(options?: NativeSessionLookupOptions): NativeSessionLookup {
    const byKey = new Map<string, string>();
    const keyFor = (provider: string, id: string, droidProfile?: DroidProfile): string =>
      provider === 'droid' ? `${provider}:${droidProfile ?? ''}:${id}` : `${provider}:${id}`;
    const add = (
      provider: string,
      id: string | undefined,
      appSessionId: string,
      droidProfile?: DroidProfile,
    ): void => {
      if (!id) return;
      const key = keyFor(provider, id, droidProfile);
      if (!byKey.has(key)) byKey.set(key, appSessionId);
    };
    const includeUnclaimedExternal = Boolean(options?.includeUnclaimedExternal);
    const durableIds = this.dependencies.history.durableSessionIds?.();
    for (const summary of this.mergeCanonicalSummaries().values()) {
      const durablyOwned =
        this.sessions.has(summary.appSessionId) ||
        (durableIds
          ? durableIds.has(summary.appSessionId)
          : this.hasPersistedSession(summary.appSessionId));
      if (!durablyOwned && !(includeUnclaimedExternal && summary.provider !== 'droid')) continue;
      const profile = summary.provider === 'droid' ? summary.droidProfile : undefined;
      add(summary.provider, summary.appSessionId, summary.appSessionId, profile);
      add(summary.provider, summary.providerSessionId, summary.appSessionId, profile);
      add(summary.provider, summary.resumeId, summary.appSessionId, profile);
      for (const oldId of summary.compactedFromProviderSessionIds ?? []) {
        add(summary.provider, oldId, summary.appSessionId, profile);
      }
    }
    if (includeUnclaimedExternal) {
      for (const [providerSessionId, binding] of this.historicalNativeBindings) {
        if (!binding.botOwned && !this.historicalBotAliases.has(providerSessionId)) continue;
        const appSessionId =
          this.historicalPatches.get(providerSessionId)?.appSessionId ?? providerSessionId;
        const profile = binding.provider === 'droid' ? binding.droidProfile : undefined;
        add(binding.provider, providerSessionId, appSessionId, profile);
        add(binding.provider, binding.resumeId, appSessionId, profile);
      }
    }
    return ({ provider, nativeSessionId, droidProfile }) =>
      byKey.get(keyFor(provider, nativeSessionId, droidProfile));
  }

  // The patch overlay has already resolved each summary's stable app identity.
  /** Whether DROIDEX ran this session, rather than another Droid client. */
  isAppOwned(summary: SessionSummary): boolean {
    return (
      this.sessions.has(summary.appSessionId) || this.hasPersistedSession(summary.appSessionId)
    );
  }

  updateSummary(
    id: string,
    patch: SessionSummaryPatch,
    options: { touchActivity?: boolean } = {},
  ): SessionSummary | undefined {
    const liveSession = this.getLive(id);
    if (!liveSession) return undefined;

    const updated = this.withPatch(liveSession.summary, patch, options.touchActivity !== false);
    this.pendingStrictWrites.delete(updated.appSessionId);
    const durable = this.dependencies.history.syncSummaries([updated]);
    liveSession.summary = updated;
    if (durable === false) {
      this.summariesAwaitingDurability.set(updated.appSessionId, { liveSession, summary: updated });
      return copySummary(updated);
    }
    this.summariesAwaitingDurability.delete(updated.appSessionId);
    this.publishedLiveSummaries.set(updated.appSessionId, updated);
    this.publish(updated);
    return updated;
  }

  // A settings change on a chat nobody has open. The stored summary is what the
  // sidebar shows and what a later resume launches with, so patching it in place
  // is what makes the change outlive the run.
  async updateStoredSummary(
    id: string,
    patch: SessionSummaryPatch,
    options: { claimProjectThread?: boolean } = {},
  ): Promise<SessionSummary | undefined> {
    return this.serializeStoredSummaryMutation(async () => {
      const current =
        this.resolveCanonicalSummary(id) ??
        (options.claimProjectThread ? this.unownedProjectThreads.get(id) : undefined);
      if (!current || this.sessions.has(current.appSessionId)) return undefined;
      const updated = this.withPatch(current, patch, false);
      // Durable before it is published: a closed chat has no live session to
      // republish it later, so an enqueued-only write must not read as stored.
      await this.persistStrict(updated);
      if (this.sessions.has(current.appSessionId)) return undefined;
      this.cacheHistoricalSummary(updated);
      this.publish(updated);
      return updated;
    });
  }

  // Every chat, live or stored, whose cwd lies inside a directory.
  summariesWithin(directory: string): SessionSummary[] {
    const root = canonicalPath(directory);
    // Thousands of chats share a few folders, so each is resolved once.
    const canonicalCwds = new Map<string, string>();
    return [...this.mergeCanonicalSummaries().values()]
      .filter(
        (summary) =>
          isAbsolute(summary.cwd) &&
          pathWithin(root, canonicalSessionCwd(summary, canonicalCwds).cwd),
      )
      .map(copySummary);
  }

  // Capture aliases while the checkout exists; apply only after Git succeeds.
  prepareCwdReanchor(
    fromCwd: string,
    toCwd: string,
  ): (requireActive?: () => void) => Promise<SessionSummary[]> {
    if (!isAbsolute(fromCwd) || !isAbsolute(toCwd)) {
      throw new Error('Session cwd re-anchoring requires absolute paths.');
    }
    const from = canonicalPath(fromCwd);
    const to = canonicalPath(toCwd);
    const paths = new Map<string, string>();
    for (const summary of this.mergeCanonicalSummaries().values()) {
      canonicalSessionCwd(summary, paths);
    }
    return async (requireActive) =>
      this.serializeStoredSummaryMutation(async () => {
        const summaries = [...this.mergeCanonicalSummaries().values()];
        const affected = summaries.filter(
          (summary) =>
            isAbsolute(summary.cwd) &&
            pathWithin(from, paths.get(summary.cwd) ?? canonicalPath(summary.cwd)),
        );
        if (affected.some((summary) => this.sessions.has(summary.appSessionId))) {
          throw new Error('A live session is still using this worktree.');
        }
        const updated = affected.map((summary) =>
          this.withPatch(
            summary,
            {
              cwd: movedPath(paths.get(summary.cwd) ?? canonicalPath(summary.cwd), from, to),
              workspaceKind: 'folder',
            },
            false,
          ),
        );
        if (updated.length === 0) {
          // A retry after a failed flush finds the earlier attempt's cwds already
          // in history's overlay, so nothing looks affected; success must still
          // mean those cwds are durable.
          await this.dependencies.history.flush?.();
          return [];
        }

        requireActive?.();
        this.dependencies.history.syncSummaries(updated);
        await this.dependencies.history.flush?.();
        requireActive?.();
        if (affected.some((summary) => this.sessions.has(summary.appSessionId))) {
          throw new Error('A session opened while its workspace was being re-anchored.');
        }
        for (const summary of updated) {
          this.cacheHistoricalSummary(summary);
          this.publish(summary);
        }
        this.rebuildHistoricalAliases(this.historicalSummaries.values());
        return updated.map(copySummary);
      });
  }

  async replaceProvider(
    id: string,
    providerSessionId: string,
    patch: SessionSummaryPatch = {},
  ): Promise<SessionSummary | undefined> {
    const current = this.resolveCanonicalSummary(id);
    if (!current) return undefined;
    if (current.providerSessionId === providerSessionId) return current;
    const liveSession = this.sessions.get(current.appSessionId);

    // A provider swap is compaction bookkeeping, not user-visible activity:
    // updatedAt (sidebar order, unread marker) stays where the turn left it.
    const updated = {
      ...this.withPatch(current, patch, false),
      providerSessionId,
      compactedFromProviderSessionIds: uniqueStrings([
        ...(current.compactedFromProviderSessionIds ?? []),
        current.providerSessionId,
      ]),
    };

    if (!liveSession) {
      return this.serializeStoredSummaryMutation(async () => {
        // Canonical state may have moved (reanchoring is serialized through
        // the same chain), so the replacement rebase starts from a fresh read.
        const stored = this.resolveCanonicalSummary(id);
        if (!stored) return undefined;
        if (stored.providerSessionId === providerSessionId) return stored;
        const rebased = {
          ...this.withPatch(stored, patch, false),
          providerSessionId,
          compactedFromProviderSessionIds: uniqueStrings([
            ...(stored.compactedFromProviderSessionIds ?? []),
            stored.providerSessionId,
          ]),
        };
        await this.persistStrict(rebased);
        if (this.sessions.has(stored.appSessionId)) return undefined;
        this.cacheHistoricalSummary(rebased);
        this.rebuildHistoricalAliases(this.historicalSummaries.values());
        this.publish(rebased);
        return rebased;
      });
    }

    // The runtime already speaks for the new provider, so once the write is
    // accepted the summary is rebound before it is awaited: an update that
    // lands meanwhile patches the new binding rather than storing the old one
    // over it. If the write then fails the binding stays, held for the next
    // boundary to publish, because the runtime cannot go back either.
    this.dependencies.history.syncSummaries([updated]);
    this.removeAliases(current);
    liveSession.summary = updated;
    this.indexAliases(updated);
    this.summariesAwaitingDurability.set(updated.appSessionId, { liveSession, summary: updated });
    if (current.providerSessionId)
      this.dependencies.onLiveProviderReplaced?.(current.providerSessionId);

    await this.dependencies.history.flush?.();
    if (this.sessions.get(updated.appSessionId) !== liveSession) return undefined;
    // Only this write is released here. A summary that replaced it meanwhile
    // has published itself or is held for a boundary of its own.
    if (this.summariesAwaitingDurability.get(updated.appSessionId)?.summary === updated) {
      this.summariesAwaitingDurability.delete(updated.appSessionId);
      this.publishedLiveSummaries.set(updated.appSessionId, updated);
      this.publish(updated);
    }
    return liveSession.summary;
  }

  async unregister(id: string): Promise<TLive | undefined> {
    const liveSession = this.getLive(id);
    if (!liveSession) return undefined;

    // SessionLifecycle emits session.closed immediately after unregister. Make
    // queued transcript and summary state durable before that user-visible
    // boundary rather than claiming a closed session whose final rows are only
    // in memory.
    await this.dependencies.history.flush?.();
    if (this.sessions.get(liveSession.summary.appSessionId) !== liveSession) return undefined;
    this.dependencies.history.forgetSession?.(liveSession.summary.appSessionId);
    this.historicalLoaded = false;
    this.sessions.delete(liveSession.summary.appSessionId);
    this.publishedLiveSummaries.delete(liveSession.summary.appSessionId);
    this.summariesAwaitingDurability.delete(liveSession.summary.appSessionId);
    this.removeAliases(liveSession.summary);
    this.dependencies.onLiveSetChanged?.();
    return liveSession;
  }

  retryPendingDurability(): void {
    for (const [appSessionId, pending] of this.summariesAwaitingDurability) {
      if (this.sessions.get(appSessionId) !== pending.liveSession) {
        this.summariesAwaitingDurability.delete(appSessionId);
        continue;
      }
      if (pending.liveSession.summary !== pending.summary) continue;
      this.summariesAwaitingDurability.delete(appSessionId);
      this.publishedLiveSummaries.set(appSessionId, pending.summary);
      this.publish(pending.summary);
    }
  }

  liveSessionsSnapshot(): readonly TLive[] {
    return [...this.sessions.values()];
  }

  private resolveCanonicalSummary(id: string): SessionSummary | undefined {
    const liveSession = this.getLive(id);
    if (liveSession) return liveSession.summary;

    this.ensureHistoricalSummaries();
    const direct = this.historicalSummaries.get(id);
    if (direct) return direct;
    const indexed = this.historicalAliases.get(id);
    return indexed ? this.historicalSummaries.get(indexed) : undefined;
  }

  private mergeCanonicalSummaries(): Map<string, SessionSummary> {
    this.ensureHistoricalSummaries();
    const summaries = new Map(this.historicalSummaries);
    for (const liveSession of this.sessions.values()) {
      const appSessionId = liveSession.summary.appSessionId;
      summaries.set(
        appSessionId,
        this.publishedLiveSummaries.get(appSessionId) ?? liveSession.summary,
      );
    }
    return summaries;
  }

  private ensureHistoricalSummaries(): void {
    const revision = this.dependencies.history.revision;
    const historicalChanged =
      !this.historicalLoaded || revision === undefined || revision !== this.historicalRevision;
    if (!historicalChanged) return;

    const { patches, hiddenProviderSessionIds } =
      this.dependencies.history.summaryPatchesAndHidden();
    this.unownedProjectThreads.clear();
    const canonicalCwds = new Map<string, string>();
    const ordinarySummaries = new Map<string, SessionSummary>();
    this.mergeHistoricalSummaries(
      ordinarySummaries,
      this.dependencies.loadOrdinarySessions(),
      patches,
      hiddenProviderSessionIds,
      canonicalCwds,
    );
    const summaries = new Map(ordinarySummaries);
    this.mergeHistoricalSummaries(
      summaries,
      this.dependencies.loadMissionControlSessions(),
      patches,
      hiddenProviderSessionIds,
      canonicalCwds,
    );

    const nativeBindings = this.dependencies.history.sessionNativeBindings?.() ?? new Map();
    this.historicalPatches = patches;
    this.historicalNativeBindings = nativeBindings;
    this.historicalBotAliases = collectBotAliases(
      patches.values(),
      summaries.values(),
      nativeBindings,
    );
    this.hiddenHistoricalProviderSessionIds = hiddenProviderSessionIds;
    this.ordinaryHistoricalSummaries = ordinarySummaries;
    this.historicalSummaries = summaries;
    this.rebuildHistoricalAliases(summaries.values());
    this.historicalRevision = revision;
    this.historicalLoaded = true;
  }

  private mergeHistoricalSummaries(
    target: Map<string, SessionSummary>,
    sessions: HistoricalSession[],
    patches: Map<string, Partial<SessionSummary>>,
    hiddenProviderSessionIds: Set<string>,
    canonicalCwds: Map<string, string>,
  ): void {
    for (const historical of sessions) {
      const summary = canonicalSessionCwd(
        applyCachedSummary(historical.summary, patches),
        canonicalCwds,
      );
      const providerSessionId = summary.providerSessionId ?? summary.appSessionId;
      if (hiddenProviderSessionIds.has(providerSessionId)) continue;
      // Another profile's project thread: Droid's shared session store shows
      // its file here, and no row of this profile's history claims it.
      if (summary.projectThread && !patches.has(providerSessionId)) {
        this.unownedProjectThreads.set(summary.appSessionId, summary);
        continue;
      }

      target.set(summary.appSessionId, summary);
    }
  }

  private withPatch(
    summary: SessionSummary,
    patch: SessionSummaryPatch,
    touchActivity = true,
  ): SessionSummary {
    // updatedAt drives sidebar ordering and the renderer's unread marker, so it
    // must only move for user-visible activity. Passive telemetry patches
    // (token usage, context stats, compaction counters) keep the timestamp.
    const updated = copySummary({
      ...summary,
      ...withoutIdentityFields(patch),
      updatedAt: touchActivity
        ? Math.max(summary.updatedAt + 1, this.dependencies.now())
        : summary.updatedAt,
    });
    if (typeof patch.cwd === 'string' && isAbsolute(updated.cwd)) {
      updated.cwd = canonicalPath(updated.cwd);
    }
    return updated;
  }

  private project(summary: SessionSummary): SessionSummary {
    const canonical = copySummary(summary);
    const projected = this.dependencies.projectSummary(canonical);
    const merged = copySummary({ ...canonical, ...withoutIdentityFields(projected) });
    if (!projected.projectThread) delete merged.projectThread;
    return merged;
  }

  private async persistStrict(summary: SessionSummary): Promise<void> {
    const id = summary.appSessionId;
    this.pendingStrictWrites.set(id, summary);
    try {
      const durable = this.dependencies.history.syncSummaries([summary]);
      if (this.dependencies.history.flush) await this.dependencies.history.flush();
      else if (durable === false)
        throw new Error('History durability is pending and no strict flush is available.');
      if (this.pendingStrictWrites.get(id) !== summary)
        throw new Error('Session changed while awaiting history durability.');
    } finally {
      if (this.pendingStrictWrites.get(id) === summary) this.pendingStrictWrites.delete(id);
    }
  }

  private publish(summary: SessionSummary): void {
    this.dependencies.onSummaryUpdated(this.project(summary));
  }

  private indexAliases(summary: SessionSummary): void {
    for (const providerSessionId of providerIds(summary)) {
      this.providerAliases.set(providerSessionId, summary.appSessionId);
    }
  }

  private removeAliases(summary: SessionSummary): void {
    for (const providerSessionId of providerIds(summary)) {
      if (this.providerAliases.get(providerSessionId) === summary.appSessionId) {
        this.providerAliases.delete(providerSessionId);
      }
    }
  }

  private rebuildHistoricalAliases(summaries: Iterable<SessionSummary>): void {
    this.historicalAliases.clear();
    for (const summary of summaries) {
      this.historicalAliases.set(summary.appSessionId, summary.appSessionId);
      for (const providerSessionId of providerIds(summary)) {
        this.historicalAliases.set(providerSessionId, summary.appSessionId);
      }
    }
  }

  private cacheHistoricalSummary(summary: SessionSummary): void {
    const cached = copySummary(summary);
    this.unownedProjectThreads.delete(cached.appSessionId);
    this.historicalSummaries.set(cached.appSessionId, cached);
    if (cached.sessionPurpose !== 'mission-control') {
      this.ordinaryHistoricalSummaries.set(cached.appSessionId, cached);
    }
    this.historicalPatches.set(cached.appSessionId, cached);
    for (const providerSessionId of providerIds(cached)) {
      this.historicalPatches.set(providerSessionId, cached);
    }
    if (isBotSummary(cached)) addBotAliases(this.historicalBotAliases, cached);
  }
}

function addBotAliases(target: Set<string>, summary: Partial<SessionSummary>): void {
  if (summary.appSessionId) target.add(summary.appSessionId);
  if (summary.providerSessionId) target.add(summary.providerSessionId);
  if (summary.resumeId) target.add(summary.resumeId);
  for (const oldId of summary.compactedFromProviderSessionIds ?? []) target.add(oldId);
}

function collectBotAliases(
  patches: Iterable<Partial<SessionSummary>>,
  summaries: Iterable<SessionSummary>,
  nativeBindings: ReadonlyMap<string, SessionFileNativeBinding>,
): Set<string> {
  const aliases = new Set<string>();
  for (const patch of patches) {
    if (isBotSummary(patch)) addBotAliases(aliases, patch);
  }
  for (const summary of summaries) {
    if (isBotSummary(summary)) addBotAliases(aliases, summary);
  }
  for (const [providerSessionId, binding] of nativeBindings) {
    if (binding.botOwned || aliases.has(providerSessionId)) {
      aliases.add(providerSessionId);
      if (binding.resumeId) aliases.add(binding.resumeId);
    }
  }
  return aliases;
}

function canonicalSessionCwd(
  summary: SessionSummary,
  canonicalCwds?: Map<string, string>,
): SessionSummary {
  if (!isAbsolute(summary.cwd)) return summary;
  let cwd = canonicalCwds?.get(summary.cwd);
  if (cwd === undefined) {
    cwd = canonicalPath(summary.cwd);
    canonicalCwds?.set(summary.cwd, cwd);
  }
  return cwd === summary.cwd ? summary : { ...summary, cwd };
}

function providerIds(summary: SessionSummary): string[] {
  return uniqueStrings([
    summary.providerSessionId,
    ...(summary.compactedFromProviderSessionIds ?? []),
  ]);
}

function withoutIdentityFields(patch: Partial<SessionSummary>): SessionSummaryPatch {
  const safePatch = { ...patch };
  delete safePatch.appSessionId;
  delete safePatch.providerSessionId;
  delete safePatch.compactedFromProviderSessionIds;
  delete safePatch.missionId;
  delete safePatch.provider;
  delete safePatch.droidProfile;
  return safePatch;
}

function copySummary(summary: SessionSummary): SessionSummary {
  return {
    ...summary,
    ...(summary.compactedFromProviderSessionIds
      ? { compactedFromProviderSessionIds: [...summary.compactedFromProviderSessionIds] }
      : {}),
    features: summary.features.map(copyFeature),
  };
}

function copyFeature(feature: BridgeFeature): BridgeFeature {
  return {
    ...feature,
    preconditions: [...feature.preconditions],
    expectedBehavior: [...feature.expectedBehavior],
    verificationSteps: [...feature.verificationSteps],
    ...(feature.fulfills ? { fulfills: [...feature.fulfills] } : {}),
  };
}
