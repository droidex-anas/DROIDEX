import { providerSessionsDir } from './droidexPaths.js';
import { altSessionRoots } from './droidProfiles.js';
import type { SessionFileChange } from './sessionFileCache.js';
import type { SessionListFilterOptions, SessionListPage } from './sessionListFilter.js';
import type { SessionFileWatcher, SessionFileWatcherOptions } from './sessionFileWatcher.js';
import { errMsg } from './errors.js';

interface SessionFileServingHistory {
  /** Goes up when a chat changes. Without one, every reconcile may have changed a chat. */
  readonly revision?: number;
  reconcileSessionFiles(): Promise<number>;
  reconcileSessionFilePaths(changes: SessionFileChange[]): Promise<number>;
}

interface SessionFileServingDependencies {
  history: SessionFileServingHistory;
  startWatcher: (options: SessionFileWatcherOptions) => SessionFileWatcher | null;
  isLiveSession: (providerSessionId: string) => boolean;
  // Applied only to shared Droid roots; provider-sessions/ is always app-owned.
  isWatchedSession?: (providerSessionId: string) => boolean;
  beforeBootReconcile?: () => Promise<void>;
  isShutdownStarted: () => boolean;
  retryPendingLaunchSettings: (providerSessionIds?: string[]) => void;
  listSummaries: (options?: SessionListFilterOptions) => SessionListPage;
  emitList: (page: SessionListPage) => void;
  onFilesReconciled?: (changes: SessionFileChange[] | null) => void;
  onSessionFileWrite?: (providerSessionId: string) => void;
}

const ignoreError = (): undefined => undefined;

export class SessionFileServing {
  private bootstrapDone = false;
  private bootReconcile: Promise<void> | null = null;
  private bootReconciled = false;
  private bootChanges: Map<string, SessionFileChange> | null = new Map();
  private reconcileTail: Promise<void> = Promise.resolve();
  // One watcher per scanned session-file root (Droid's own tree, and the
  // transcripts DROIDEX writes for the other providers).
  private watchers: SessionFileWatcher[] = [];
  private lastListOptions?: SessionListFilterOptions;
  private lastEmittedListKey?: string;
  private listedRevision?: number;

  constructor(private readonly dependencies: SessionFileServingDependencies) {}

  start(): void {
    this.bootstrap();
  }

  async list(options: SessionListFilterOptions): Promise<void> {
    this.lastListOptions = options;
    await this.whenBootReconciled();
    if (!this.dependencies.isShutdownStarted() && this.lastListOptions === options) {
      this.emit(options);
    }
  }

  // History restore uses the worker-published path mirror. Loading before the
  // first boot reconcile finishes reports "not found" for sessions that are
  // already on disk, including every origin/main upgrade whose derived cache
  // does not exist yet.
  async whenBootReconciled(): Promise<void> {
    this.bootstrap();
    const boot = this.bootReconcile;
    if (boot) await boot;
  }

  finalizeReplacedProvider(providerSessionId: string): void {
    if (this.dependencies.isShutdownStarted() || this.watchers.length === 0) return;
    const path = this.consumeLiveSessionFile(providerSessionId);
    const changes = path ? [{ providerSessionId, path }] : null;
    const reconcile = this.queueReconcile(() => this.reconcileExternal(changes));
    void reconcile.catch((error: unknown) => {
      this.markCacheStale();
      console.error(`Finalized session file reconcile failed: ${errMsg(error)}`);
    });
  }

  async finalizeClosedProvider(providerSessionId: string): Promise<void> {
    if (this.dependencies.isShutdownStarted()) return;
    const path = this.consumeLiveSessionFile(providerSessionId);
    const changes = path ? [{ providerSessionId, path }] : null;
    await this.queueReconcile(() => this.reconcileExternal(changes));
  }

  // For a file read through the index before the watcher reports it, or never
  // will while its session is live: a copy about to be opened, or a live
  // chat's transcript. Without a known path it is found by a full scan.
  async indexNow(change: SessionFileChange | null): Promise<void> {
    await this.whenBootReconciled();
    await this.queueReconcile(() => this.reconcileExternal(change ? [change] : null));
  }

  async close(): Promise<void> {
    for (const watcher of this.watchers) watcher.close();
    await this.reconcileTail;
  }

  watcherCount(): number {
    return this.watchers.length;
  }

  /** Where an open session's own file is being written, once a watcher has seen it. */
  liveSessionFile(providerSessionId: string): string | undefined {
    for (const watcher of this.watchers) {
      const path = watcher.liveSessionFile(providerSessionId);
      if (path) return path;
    }
    return undefined;
  }

  // The session whose file was just finalized lives under exactly one root.
  private consumeLiveSessionFile(providerSessionId: string): string | undefined {
    for (const watcher of this.watchers) {
      const path = watcher.consumeLiveSessionFile(providerSessionId);
      if (path) return path;
    }
    return undefined;
  }

  private listPage(options?: SessionListFilterOptions) {
    this.listedRevision = this.dependencies.history.revision;
    return this.dependencies.listSummaries(options);
  }

  private emit(options?: SessionListFilterOptions): void {
    const page = this.listPage(options);
    const key = JSON.stringify(page);
    this.dependencies.emitList(page);
    this.lastEmittedListKey = key;
  }

  private emitChangedList(options?: SessionListFilterOptions): void {
    if (this.dependencies.isShutdownStarted()) return;
    const page = this.listPage(options);
    const key = JSON.stringify(page);
    if (key === this.lastEmittedListKey) return;
    this.dependencies.emitList(page);
    this.lastEmittedListKey = key;
  }

  private bootstrap(): void {
    if (!this.bootstrapDone) {
      this.bootstrapDone = true;
      const watch = (root?: string, filterOwnership = true): void => {
        const watcher = this.dependencies.startWatcher({
          ...(root !== undefined ? { root } : {}),
          isLiveSession: this.dependencies.isLiveSession,
          ...(filterOwnership && this.dependencies.isWatchedSession
            ? { isWatchedSession: this.dependencies.isWatchedSession }
            : {}),
          ...(this.dependencies.onSessionFileWrite
            ? { onSessionFileWrite: this.dependencies.onSessionFileWrite }
            : {}),
          onExternalChange: (changes) => {
            if (this.dependencies.isShutdownStarted()) return;
            if (!this.bootReconciled) {
              this.rememberBootChanges(changes);
              return;
            }
            const reconcile = this.queueReconcile(async () => {
              await this.reconcileFiles(changes);
              // A working subagent keeps writing its own file, which lists no chat.
              const { revision } = this.dependencies.history;
              if (revision === undefined || revision !== this.listedRevision)
                this.emitChangedList(this.lastListOptions);
            });
            void reconcile.catch((error: unknown) => {
              this.markCacheStale();
              console.error(`Session file cache reconcile failed: ${errMsg(error)}`);
            });
          },
        });
        if (watcher) this.watchers.push(watcher);
      };
      watch(undefined, true);
      watch(providerSessionsDir(), false);
      for (const { root } of altSessionRoots()) watch(root, true);
    }
    if (this.bootReconciled || this.bootReconcile) return;

    const boot = this.queueReconcile(async () => {
      if (this.dependencies.isShutdownStarted()) return;
      await this.dependencies.beforeBootReconcile?.();
      if (this.dependencies.isShutdownStarted()) return;
      await this.dependencies.history.reconcileSessionFiles();
      while (!this.dependencies.isShutdownStarted()) {
        const changes = this.takeBootChanges();
        if (changes === undefined) break;
        if (changes) await this.dependencies.history.reconcileSessionFilePaths(changes);
        else await this.dependencies.history.reconcileSessionFiles();
      }
      if (this.dependencies.isShutdownStarted()) return;
      this.dependencies.retryPendingLaunchSettings();
      this.bootReconciled = true;
    }).finally(() => {
      if (this.bootReconcile === boot) this.bootReconcile = null;
    });
    this.bootReconcile = boot;
  }

  private rememberBootChanges(changes: SessionFileChange[] | null): void {
    if (!changes) {
      this.bootChanges = null;
      return;
    }
    if (!this.bootChanges) return;
    for (const change of changes) this.bootChanges.set(change.providerSessionId, change);
  }

  private takeBootChanges(): SessionFileChange[] | null | undefined {
    const changes = this.bootChanges;
    this.bootChanges = new Map();
    if (!changes) return null;
    return changes.size > 0 ? [...changes.values()] : undefined;
  }

  private markCacheStale(): void {
    if (this.dependencies.isShutdownStarted()) return;
    this.bootReconciled = false;
    this.bootChanges = new Map();
  }

  private queueReconcile(operation: () => Promise<void>): Promise<void> {
    const result = this.reconcileTail.then(operation, operation);
    // Settled tail: callers still observe `result`; close() must not inherit an
    // unhandled rejection from a reconcile that raced a removed session file.
    this.reconcileTail = result.catch(ignoreError);
    return result;
  }

  private async reconcileExternal(changes: SessionFileChange[] | null): Promise<void> {
    await this.reconcileFiles(changes);
    this.emitChangedList(this.lastListOptions);
  }

  private async reconcileFiles(changes: SessionFileChange[] | null): Promise<void> {
    if (this.dependencies.isShutdownStarted()) return;
    if (changes) await this.dependencies.history.reconcileSessionFilePaths(changes);
    else await this.dependencies.history.reconcileSessionFiles();
    if (this.dependencies.isShutdownStarted()) return;
    this.dependencies.retryPendingLaunchSettings(
      changes?.map(({ providerSessionId }) => providerSessionId),
    );
    this.dependencies.onFilesReconciled?.(changes);
  }
}
