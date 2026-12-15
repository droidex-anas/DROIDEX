import { randomUUID } from 'node:crypto';
import { ProcessCheckoutClaims } from './processCheckoutClaims.js';
import type { AgentProcess } from '@droidex/protocol';
import { descendantsOf, sameProcess, type ProcessRecord } from './processTree.js';
import { startsMcpServer } from './mcpServerCommand.js';
import { killProcessTree, OwnedProcessesFoundError } from './processTermination.js';
import { sameProcessList, visibleProcesses } from './processPresentation.js';

export interface AgentProcessMonitorDependencies {
  listProcesses: (signal?: AbortSignal) => Promise<ProcessRecord[]>;
  listWorkingDirectories: (pids: number[]) => Promise<Map<number, string>>;
  // Resolves null when the port scan produced nothing usable; the previous
  // snapshot is then kept rather than blanking every port chip.
  listListeningPorts: () => Promise<Map<number, number[]> | null>;
  kill: (pid: number, signal: 'SIGTERM' | 'SIGKILL') => void;
  emit: (appSessionId: string, processes: AgentProcess[]) => void;
  onSnapshotChanged?: () => void;
  // True while any primary or child turn is actively running; prevents backing
  // off to QUIET_TICK_MS during long silent turns before a subprocess starts.
  hasActiveTurns?: () => boolean;
  schedule: (callback: () => void, ms: number) => { cancel(): void };
  // Referenced twin of `schedule`, used only for the kill grace poll so a
  // shutdown cannot exit the loop before the SIGKILL sweep runs.
  scheduleKillPoll: (callback: () => void, ms: number) => { cancel(): void };
  now: () => number;
}

export const TICK_MS = 2000;
// A stable provider with live descendants scans at the idle cadence; a quiet
// provider with no work descendants backs off further until activity resumes.
// Registration, turn starts, and new descendants keep the fast cadence for a
// window, because that is when dev servers and build processes actually appear.
export const IDLE_TICK_MS = 10000;
export const QUIET_TICK_MS = 60_000;
const ACTIVE_WINDOW_MS = 60_000;
const PORT_SCAN_EVERY = 3;

interface ManagedRoot {
  appSessionId: string;
  displayCommand?: string | undefined;
  kind: 'provider' | 'provisional' | 'work';
  isAlive: () => boolean;
  managedId: string;
  startedAt?: number;
  terminate: () => Promise<boolean>;
}

type TrackedRoot =
  | ManagedRoot
  | {
      appSessionId: string;
      displayCommand?: string | undefined;
      kind: 'provider' | 'provisional' | 'work';
      isAlive: () => boolean;
      startedAt?: number;
      terminate?: undefined;
    }
  | {
      appSessionId: string;
      displayCommand?: string | undefined;
      kind: 'adopted';
      startedAt: number;
    };

interface TrackRootOptions {
  kind?: 'provider' | 'provisional' | 'work';
  displayCommand?: string | undefined;
  startedAt?: number | undefined;
  terminate?: (() => Promise<boolean>) | undefined;
}

function isManagedRoot(root: TrackedRoot): root is ManagedRoot {
  return root.kind !== 'adopted' && root.terminate !== undefined;
}

function matchesRoot(root: TrackedRoot, row: ProcessRecord | undefined): boolean {
  if (!row || (root.kind !== 'adopted' && !root.isAlive())) return false;
  // Only the exact live provider can establish its first start-time identity.
  return root.startedAt === undefined || sameProcess({ startedAt: root.startedAt }, row);
}

function dedupeByPid(rows: readonly ProcessRecord[]): ProcessRecord[] {
  const seen = new Set<number>();
  const out: ProcessRecord[] = [];
  for (const row of rows) {
    if (seen.has(row.pid)) continue;
    seen.add(row.pid);
    out.push(row);
  }
  return out;
}

export class AgentProcessMonitor {
  private readonly checkoutClaims = new ProcessCheckoutClaims();
  private readonly roots = new Map<number, TrackedRoot>();
  private readonly closing = new Map<string, { promise: Promise<void>; abortIfOwned: boolean }>();
  // appSessionId -> recognises the processes its provider runs for itself
  // (stdio MCP servers, harness helpers), which belong to no one the user can
  // act on.
  private readonly ignoredCommands = new Map<string, (command: string) => boolean | 'self'>();
  private readonly current = new Map<string, AgentProcess[]>();
  private readonly published = new Map<string, AgentProcess[]>();
  // OS-owned descendants only; daemon-managed roots and their subtrees stay in
  // managedDescendants so they never enter raw-PID cleanup or the crash journal.
  private readonly descendants = new Map<string, ProcessRecord[]>();
  private readonly managedDescendants = new Map<
    string,
    { rows: ProcessRecord[]; rootByPid: Map<number, { pid: number; root: ManagedRoot }> }
  >();
  // pid -> the first observed start time for it, held steady against `ps` jitter.
  private readonly startTimeByPid = new Map<number, number>();
  private ports = new Map<number, number[]>();
  private ticks = 0;
  private lastActivityAt = 0;
  private timer: { cancel(): void } | null = null;
  private timerDelayMs = 0;
  private scanning: Promise<void> | null = null;
  private lastScanFailed = false;
  private lastPublishFailed = false;
  private disposed = false;
  private persistedSnapshot = '';
  private snapshotDirty = true;

  constructor(private readonly d: AgentProcessMonitorDependencies) {}

  // The provider spawns stdio MCP servers and its own helpers as its children,
  // so the walk finds them; they are the agent's plumbing, not the session's
  // work, and a row for one would also block idle retirement forever.
  setIgnoredCommands(appSessionId: string, isIgnored: (command: string) => boolean | 'self'): void {
    this.ignoredCommands.set(appSessionId, isIgnored);
  }

  track(
    appSessionId: string,
    rootPid: number,
    isAlive: () => boolean,
    options: TrackRootOptions = {},
  ): void {
    if (this.disposed || !isAlive()) return;
    const closing = this.closing.get(appSessionId);
    if (closing && !closing.abortIfOwned) return;
    const kind = options.kind ?? 'provider';
    const previous = this.roots.get(rootPid);
    const sameIdentity =
      previous === undefined ||
      options.startedAt === undefined ||
      previous.startedAt === undefined ||
      (isManagedRoot(previous) && options.terminate !== undefined
        ? previous.startedAt === options.startedAt
        : sameProcess({ startedAt: options.startedAt }, { startedAt: previous.startedAt }));
    if (
      previous?.appSessionId === appSessionId &&
      previous.kind !== 'adopted' &&
      previous.isAlive() &&
      isManagedRoot(previous) === (options.terminate !== undefined) &&
      sameIdentity
    ) {
      if (previous.kind === 'provisional') previous.kind = kind;
      if (previous.startedAt === undefined && options.startedAt !== undefined) {
        previous.startedAt = options.startedAt;
      }
      if (isManagedRoot(previous) && options.terminate !== undefined) {
        previous.terminate = options.terminate;
      }
      if (options.displayCommand !== undefined) previous.displayCommand = options.displayCommand;
      return;
    }
    if (previous) {
      if (isManagedRoot(previous)) this.pruneManagedRoot(previous.appSessionId, previous);
      this.startTimeByPid.delete(rootPid);
    }
    this.roots.set(
      rootPid,
      options.terminate !== undefined
        ? {
            appSessionId,
            kind,
            isAlive,
            managedId: randomUUID(),
            displayCommand: options.displayCommand,
            ...(options.startedAt !== undefined ? { startedAt: options.startedAt } : {}),
            terminate: options.terminate,
          }
        : {
            appSessionId,
            kind,
            isAlive,
            displayCommand: options.displayCommand,
            ...(options.startedAt !== undefined ? { startedAt: options.startedAt } : {}),
          },
    );
    this.noteActivity();
    this.arm();
  }

  noteActivity(): void {
    if (this.disposed) return;
    this.lastActivityAt = this.d.now();
    if (this.timer && this.timerDelayMs > TICK_MS) {
      this.disarm();
      this.arm();
    }
  }

  // Compaction retires the provider that spawned this session's processes, so
  // re-root its children before it goes: once it exits they are reparented to
  // launchd and nothing can find them from its pid again.
  // Resolves false when the process table could not be read: the caller must
  // then keep the old root tracked, or its children become unkillable orphans.
  async adoptDescendantsAsRoots(
    appSessionId: string,
    rootPid: number,
    isCurrent: () => boolean = () => true,
  ): Promise<boolean> {
    const root = this.roots.get(rootPid);
    if (root?.appSessionId !== appSessionId || this.closing.has(appSessionId)) return false;
    let table: ProcessRecord[];
    try {
      table = await this.d.listProcesses();
    } catch {
      // Nothing to adopt from; the session keeps whatever it already had.
      return false;
    }
    if (this.roots.get(rootPid) !== root || this.closing.has(appSessionId) || !isCurrent())
      return false;
    const parent = table.find((row) => row.pid === rootPid);
    if (!parent || !matchesRoot(root, parent)) return false;
    root.startedAt = parent.startedAt;
    // Direct children only, the walk from each of them is transitive, and a
    // grandchild tracked as well would be listed twice.
    for (const row of table) {
      if (row.ppid !== rootPid) continue;
      this.roots.set(row.pid, {
        appSessionId,
        kind: 'adopted',
        startedAt: row.startedAt,
      });
    }
    this.persistSnapshot();
    return true;
  }

  untrack(rootPid: number, appSessionId: string): void {
    const removed = this.roots.get(rootPid);
    if (removed?.appSessionId !== appSessionId) return;
    this.roots.delete(rootPid);
    if (isManagedRoot(removed)) this.pruneManagedRoot(appSessionId, removed);
    this.startTimeByPid.delete(rootPid);
    this.dropIfRootless(appSessionId);
    this.persistSnapshot();
    if (!this.hasWork()) this.disarm();
  }

  private pruneManagedRoot(appSessionId: string, root: ManagedRoot): void {
    const managed = this.managedDescendants.get(appSessionId);
    if (!managed) return;
    for (const [pid, owner] of managed.rootByPid) {
      if (owner.root === root) {
        managed.rootByPid.delete(pid);
        this.startTimeByPid.delete(pid);
      }
    }
    managed.rows = managed.rows.filter((row) => managed.rootByPid.has(row.pid));
    if (managed.rows.length === 0) this.managedDescendants.delete(appSessionId);
  }

  // Called once a root is gone: if it was the session's last one, drop its
  // snapshot so processesFor/hasProcesses stop reporting stale processes, and
  // clear the renderer if it was showing something.
  private dropIfRootless(appSessionId: string): void {
    if ([...this.roots.values()].some((root) => root.appSessionId === appSessionId)) return;
    this.ignoredCommands.delete(appSessionId);
    this.descendants.delete(appSessionId);
    this.managedDescendants.delete(appSessionId);
    this.publish(appSessionId, []);
  }

  processesFor(appSessionId: string): AgentProcess[] {
    return this.current.get(appSessionId) ?? [];
  }

  snapshot(): Record<string, AgentProcess[]> {
    return Object.fromEntries(this.current);
  }

  // Presentation controls idle scheduling. Explicit cleanup uses fresh raw
  // ownership instead, so an unpublished server cannot be killed.
  hasProcesses(appSessionId: string): boolean {
    return this.processesFor(appSessionId).length > 0;
  }

  // Safety checks bypass presentation age filters and the periodic scan.
  async hasOwnedProcesses(appSessionId: string): Promise<boolean> {
    const found = (await this.inspectWork()).some((entry) => entry.appSessionId === appSessionId);
    if (found) this.noteActivity();
    return found;
  }

  async usesWorktree(cwd: string): Promise<boolean> {
    const before = await this.inspectWorkSnapshot(true);
    // Deletion must yield to any process using the checkout, not only process
    // trees the agent monitor happens to own: utility terminals are hosted by
    // Electron, and a shell can outlive the chat it was opened beside.
    const directories = await this.d.listWorkingDirectories(before.table.map((row) => row.pid));
    const current = await this.inspectWorkSnapshot(true);
    return this.checkoutClaims.usesWorktree(
      cwd,
      before.work,
      directories,
      current.work,
      current.table,
    );
  }

  private async inspectWork(): Promise<{ appSessionId: string; row: ProcessRecord }[]> {
    return (await this.inspectWorkSnapshot()).work;
  }

  private async inspectWorkSnapshot(scanSystem = false): Promise<{
    work: { appSessionId: string; row: ProcessRecord }[];
    table: ProcessRecord[];
  }> {
    const roots = new Map(this.roots);
    const table = roots.size > 0 || scanSystem ? await this.d.listProcesses() : [];
    if (
      this.disposed ||
      roots.size !== this.roots.size ||
      [...roots].some(([pid, root]) => this.roots.get(pid) !== root)
    )
      throw new Error('Process ownership changed during cleanup. Try again.');
    const byPid = new Map(table.map((row) => [row.pid, row]));
    const work: { appSessionId: string; row: ProcessRecord }[] = [];
    for (const [pid, root] of roots) {
      const row = byPid.get(pid);
      if (!row || !matchesRoot(root, row)) continue;
      root.startedAt ??= row.startedAt;
      const owned = root.kind === 'adopted' || root.kind === 'work' ? [row] : [];
      for (const child of this.withoutIgnored(
        root.appSessionId,
        [...owned, ...descendantsOf(table, [pid])],
        table,
      )) {
        work.push({ appSessionId: root.appSessionId, row: child });
      }
    }
    return { work, table };
  }

  snapshotPids(): { appSessionId: string; pid: number; startedAt: number }[] {
    const out: { appSessionId: string; pid: number; startedAt: number }[] = [];
    const seen = new Set<number>();
    // Roots first, so `killRecorded` (which signals deepest-last) reaps a
    // parent only after the children it owns. Managed roots are excluded so
    // daemon-owned background processes are never reaped by raw PID.
    for (const [pid, root] of this.roots) {
      if (isManagedRoot(root) || root.startedAt === undefined) continue;
      seen.add(pid);
      out.push({ appSessionId: root.appSessionId, pid, startedAt: root.startedAt });
    }
    for (const [appSessionId, rows] of this.descendants) {
      for (const row of rows) {
        if (seen.has(row.pid)) continue;
        seen.add(row.pid);
        out.push({ appSessionId, pid: row.pid, startedAt: row.startedAt });
      }
    }
    return out;
  }

  scan(): Promise<void> {
    if (this.scanning) return this.scanning;
    this.scanning = this.scanOnce().finally(() => {
      this.scanning = null;
    });
    return this.scanning;
  }

  async stop(appSessionId: string, pid: number, managedId?: string): Promise<boolean> {
    const managedOwner = this.managedDescendants.get(appSessionId)?.rootByPid.get(pid);
    if (managedOwner) {
      if (
        managedId !== managedOwner.root.managedId ||
        this.roots.get(managedOwner.pid) !== managedOwner.root ||
        managedOwner.root.appSessionId !== appSessionId ||
        !managedOwner.root.isAlive()
      ) {
        return false;
      }
      const stopped = await managedOwner.root.terminate();
      await this.scan();
      return stopped;
    }
    if (managedId !== undefined) return false;
    const rows = this.descendants.get(appSessionId) ?? [];
    const target = rows.find((row) => row.pid === pid);
    if (!target) return false;
    await killProcessTree([target, ...descendantsOf(rows, [pid])], this.d);
    await this.scan();
    return true;
  }

  killSession(appSessionId: string, options?: { abortIfOwned?: boolean }): Promise<void> {
    const abortIfOwned = options?.abortIfOwned === true;
    const pending = this.closing.get(appSessionId);
    if (pending) {
      if (!abortIfOwned) {
        pending.abortIfOwned = false;
        return pending.promise.catch((error: unknown) => {
          if (error instanceof OwnedProcessesFoundError) return this.killSession(appSessionId);
          throw error;
        });
      }
      return pending.promise;
    }
    const entry = { promise: Promise.resolve(), abortIfOwned };
    const closing = Promise.resolve().then(async () => {
      try {
        const rootsForSession = () =>
          [...this.roots].filter(([, root]) => root.appSessionId === appSessionId);
        const snapshotRoots = new Map(rootsForSession());
        const partitionRoots = (roots: Iterable<[number, TrackedRoot]>) => {
          const managed: [number, ManagedRoot][] = [];
          const os: [number, TrackedRoot][] = [];
          for (const [pid, root] of roots) {
            if (isManagedRoot(root)) managed.push([pid, root]);
            else os.push([pid, root]);
          }
          return { managed, os };
        };
        const shouldAbortIfOwned = () => entry.abortIfOwned;
        const terminateManaged = async (managed: readonly [number, ManagedRoot][]) => {
          if (managed.length === 0) return;
          if (shouldAbortIfOwned()) {
            const table = await this.d.listProcesses();
            const byPid = new Map(table.map((row) => [row.pid, row]));
            const hasLiveManaged = managed.some(([pid, root]) => {
              if (this.roots.get(pid) !== root) return false;
              const row = byPid.get(pid);
              return row !== undefined && matchesRoot(root, row);
            });
            if (hasLiveManaged && shouldAbortIfOwned()) throw new OwnedProcessesFoundError();
            if (shouldAbortIfOwned()) return;
          }
          const results = await Promise.allSettled(
            managed.map(async ([pid, root]) => {
              if (this.roots.get(pid) !== root || !root.isAlive()) return;
              const terminated = await root.terminate();
              if (!terminated && this.roots.get(pid) === root && root.isAlive()) {
                throw new Error(`Daemon did not terminate background process ${String(pid)}.`);
              }
            }),
          );
          const failed = results.find((result) => result.status === 'rejected');
          if (failed) throw failed.reason;
        };
        // Do not wait for the UI/port scan during shutdown. Keep provider roots
        // available for discovery until the final identity-checked kill sweep.
        const discoverRoots = (table: ProcessRecord[], roots: Iterable<[number, TrackedRoot]>) => {
          const byPid = new Map(table.map((row) => [row.pid, row]));
          const managedPids = rootsForSession()
            .filter(([, root]) => isManagedRoot(root))
            .map(([pid]) => pid);
          const managedTree =
            managedPids.length > 0
              ? new Set<number>([
                  ...managedPids,
                  ...descendantsOf(table, managedPids).map((row) => row.pid),
                ])
              : undefined;
          const verified = [...roots].flatMap(([pid, root]) => {
            if (this.roots.get(pid) !== root || isManagedRoot(root)) return [];
            const row = byPid.get(pid);
            if (!row || !matchesRoot(root, row)) return [];
            root.startedAt ??= row.startedAt;
            return [{ row, root }];
          });
          return this.withoutIgnored(
            appSessionId,
            dedupeByPid([
              ...verified.filter(({ root }) => root.kind !== 'provider').map(({ row }) => row),
              ...descendantsOf(
                table,
                verified.map(({ row }) => row.pid),
              ),
            ]),
            table,
          ).filter((row) => !managedTree?.has(row.pid));
        };
        const remember = (rows: ProcessRecord[]) => {
          this.descendants.set(appSessionId, rows);
          this.persistSnapshot();
        };
        const initial = partitionRoots(snapshotRoots);
        await terminateManaged(initial.managed);
        await killProcessTree(
          this.descendants.get(appSessionId) ?? [],
          this.d,
          initial.os.length > 0
            ? { discover: (table) => discoverRoots(table, initial.os), remember }
            : undefined,
          { abortIfFound: () => entry.abortIfOwned },
        );
        const addedRoots = rootsForSession().filter(
          ([pid, root]) => snapshotRoots.get(pid) !== root,
        );
        if (addedRoots.length > 0) {
          if (entry.abortIfOwned) throw new OwnedProcessesFoundError();
          const added = partitionRoots(addedRoots);
          await terminateManaged(added.managed);
          if (added.os.length > 0) {
            await killProcessTree(this.descendants.get(appSessionId) ?? [], this.d, {
              discover: (table) => discoverRoots(table, partitionRoots(rootsForSession()).os),
              remember,
            });
          }
        }
        for (const [pid, root] of this.roots) {
          if (root.appSessionId === appSessionId) this.roots.delete(pid);
        }
        this.dropIfRootless(appSessionId);
        this.persistSnapshot();
      } catch (error) {
        if (error instanceof OwnedProcessesFoundError) this.noteActivity();
        throw error;
      } finally {
        if (this.closing.get(appSessionId) === entry) this.closing.delete(appSessionId);
        if (!this.hasWork()) this.disarm();
      }
    });
    entry.promise = closing;
    this.closing.set(appSessionId, entry);
    return closing;
  }

  async killRecorded(entries: readonly { pid: number; startedAt: number }[]): Promise<void> {
    if (entries.length === 0) return;
    let table: ProcessRecord[];
    try {
      table = await this.d.listProcesses();
    } catch {
      // Can't verify start times against a live process table; leave
      // everything alone rather than risk killing a reused pid.
      return;
    }
    const alive = new Map(table.map((row) => [row.pid, row]));
    const matches = entries.flatMap((entry) => {
      const row = alive.get(entry.pid);
      // A reused pid has a different start time; leave it alone. `ps etime`
      // only resolves to the second, so allow a small window either way.
      return row && sameProcess(entry, row) ? [row] : [];
    });
    await killProcessTree(matches, this.d);
  }

  dispose(): void {
    this.disposed = true;
    this.disarm();
    this.roots.clear();
    this.ignoredCommands.clear();
    this.current.clear();
    this.published.clear();
    this.descendants.clear();
    this.managedDescendants.clear();
    this.startTimeByPid.clear();
    this.snapshotDirty = false;
  }

  private hasUnpublishedChanges(): boolean {
    return [...this.current].some(([id, rows]) => {
      const published = this.published.get(id);
      return published === undefined || !sameProcessList(published, rows);
    });
  }

  private hasWork(): boolean {
    return (
      !this.disposed && (this.roots.size > 0 || this.snapshotDirty || this.hasUnpublishedChanges())
    );
  }

  private nextScanDelayMs(): number {
    const needsRootStartTime = [...this.roots.values()].some(
      (root) => root.startedAt === undefined,
    );
    if (
      needsRootStartTime ||
      this.d.hasActiveTurns?.() === true ||
      this.d.now() - this.lastActivityAt <= ACTIVE_WINDOW_MS
    ) {
      return TICK_MS;
    }
    const hasTrackedWork =
      this.snapshotDirty ||
      this.hasUnpublishedChanges() ||
      [...this.descendants.values()].some((rows) => rows.length > 0) ||
      [...this.managedDescendants.values()].some((entry) => entry.rows.length > 0) ||
      [...this.roots.values()].some((root) => root.kind === 'adopted' || root.kind === 'work');
    return hasTrackedWork ? IDLE_TICK_MS : QUIET_TICK_MS;
  }

  private arm(): void {
    if (this.disposed || this.timer) return;
    const delayMs = this.nextScanDelayMs();
    this.timerDelayMs = delayMs;
    this.timer = this.d.schedule(() => {
      this.timer = null;
      this.timerDelayMs = 0;
      void this.scan().finally(() => {
        if (this.hasWork()) this.arm();
      });
    }, delayMs);
  }

  private disarm(): void {
    this.timer?.cancel();
    this.timer = null;
    this.timerDelayMs = 0;
  }

  // Groups tracked roots by session and computes each session's descendant
  // list, carrying forward an empty list for any session `scanOnce` already
  // knows about but that has no live descendants this tick.
  private computeDescendants(table: ProcessRecord[]): {
    os: Map<string, ProcessRecord[]>;
    managed: Map<
      string,
      { rows: ProcessRecord[]; rootByPid: Map<number, { pid: number; root: ManagedRoot }> }
    >;
    sawNew: boolean;
  } {
    const bySession = new Map<string, number[]>();
    for (const [pid, { appSessionId }] of this.roots) {
      const list = bySession.get(appSessionId) ?? [];
      list.push(pid);
      bySession.set(appSessionId, list);
    }
    let sawNew = false;
    const byPid = new Map(table.map((row) => [row.pid, row]));
    const os = new Map<string, ProcessRecord[]>();
    const managed = new Map<
      string,
      { rows: ProcessRecord[]; rootByPid: Map<number, { pid: number; root: ManagedRoot }> }
    >();
    for (const [appSessionId, rootPids] of bySession) {
      const verifiedRoots = rootPids.flatMap((pid) => {
        const root = this.roots.get(pid);
        const row = root ? byPid.get(pid) : undefined;
        return root && row && matchesRoot(root, row) ? [{ pid, root, row }] : [];
      });
      const managedRootByPid = new Map<number, { pid: number; root: ManagedRoot }>();
      const managedRows: ProcessRecord[] = [];
      for (const { pid, root, row } of verifiedRoots) {
        if (!isManagedRoot(root)) continue;
        const subtree = this.withoutIgnored(
          appSessionId,
          dedupeByPid([row, ...descendantsOf(table, [pid])]),
          table,
        );
        for (const member of subtree) {
          if (managedRootByPid.has(member.pid)) continue;
          managedRootByPid.set(member.pid, { pid, root });
          managedRows.push(member);
        }
      }
      const osRoots = verifiedRoots.filter(({ root }) => !isManagedRoot(root));
      const osWorkRoots = osRoots
        .filter(({ root }) => root.kind === 'adopted' || root.kind === 'work')
        .map(({ row }) => row);
      const osRows = this.withoutIgnored(
        appSessionId,
        dedupeByPid([
          ...osWorkRoots,
          ...descendantsOf(
            table,
            osRoots.map(({ pid }) => pid),
          ),
        ]),
        table,
      ).filter((row) => !managedRootByPid.has(row.pid));
      const known = new Set<number>([
        ...(this.descendants.get(appSessionId) ?? []).map((row) => row.pid),
        ...(this.managedDescendants.get(appSessionId)?.rows ?? []).map((row) => row.pid),
      ]);
      if (
        osRows.some((row) => !known.has(row.pid)) ||
        managedRows.some((row) => !known.has(row.pid))
      ) {
        sawNew = true;
      }
      os.set(appSessionId, osRows);
      if (managedRows.length > 0) {
        managed.set(appSessionId, { rows: managedRows, rootByPid: managedRootByPid });
      }
    }
    for (const appSessionId of this.current.keys()) {
      if (!os.has(appSessionId)) os.set(appSessionId, []);
    }
    return { os, managed, sawNew };
  }

  // An MCP server the harness starts from the user's own config, such as a
  // plugin's Playwright server, is its plumbing too. A command the agent runs
  // starts under a shell or a sandbox, never straight under the harness.
  private isHarnessMcpServer(row: ProcessRecord): boolean {
    return this.roots.get(row.ppid)?.kind === 'provider' && startsMcpServer(row.command);
  }

  // An ignored process takes its whole subtree with it, except a 'self' match:
  // an MCP server's children are implementation detail, not the session's work.
  private withoutIgnored(
    appSessionId: string,
    rows: ProcessRecord[],
    table: readonly ProcessRecord[],
  ): ProcessRecord[] {
    const isIgnored = this.ignoredCommands.get(appSessionId);
    const hidden = new Set<number>();
    const hiddenTrees = new Set<number>();
    for (const row of rows) {
      const ignored = this.isHarnessMcpServer(row) || isIgnored?.(row.command);
      if (!ignored) continue;
      hidden.add(row.pid);
      if (ignored !== 'self') hiddenTrees.add(row.pid);
    }
    if (hidden.size === 0) return rows;
    for (const row of descendantsOf(table, hiddenTrees)) hidden.add(row.pid);
    return rows.filter((row) => !hidden.has(row.pid));
  }

  // A process that has not changed must compare equal between scans, or
  // `publish` re-emits the whole list every tick and the chip's elapsed column
  // ticks backwards. Reuse the first start time seen for a pid while later
  // readings stay inside the `ps` rounding window; a reading outside it is a
  // different process on a recycled pid, so take the new value.
  private stableStartTimes(table: ProcessRecord[]): ProcessRecord[] {
    const seen = new Set<number>();
    const stable = table.map((row) => {
      seen.add(row.pid);
      const remembered = this.startTimeByPid.get(row.pid);
      if (remembered !== undefined && sameProcess({ startedAt: remembered }, row)) {
        return remembered === row.startedAt ? row : { ...row, startedAt: remembered };
      }
      this.startTimeByPid.set(row.pid, row.startedAt);
      return row;
    });
    for (const pid of this.startTimeByPid.keys()) {
      if (!seen.has(pid)) this.startTimeByPid.delete(pid);
    }
    return stable;
  }

  private rowsForPresentation(rows: readonly ProcessRecord[]): ProcessRecord[] {
    return rows.map((row) => {
      const displayCommand = this.roots.get(row.pid)?.displayCommand;
      return displayCommand === undefined ? row : { ...row, command: displayCommand };
    });
  }

  private async scanOnce(): Promise<void> {
    // Populated only once everything below has succeeded and been committed;
    // the publish loop runs after this try/catch (see below) so a throwing
    // `emit` can never be mistaken for a scan failure.
    let toPublish: Map<string, { rows: ProcessRecord[]; managedIds: Map<number, string> }> | null =
      null;
    let now = 0;
    try {
      const observedRoots = new Map(this.roots);
      const rootsUnchanged = () =>
        observedRoots.size === this.roots.size &&
        [...observedRoots].every(([pid, root]) => this.roots.get(pid) === root);
      const rawTable = observedRoots.size > 0 ? await this.d.listProcesses() : [];
      if (this.disposed || !rootsUnchanged()) return;
      const table = this.stableStartTimes(rawTable);
      now = this.d.now();
      const firstComputation = this.computeDescendants(table);
      const { sawNew } = firstComputation;
      if (sawNew) this.lastActivityAt = now;
      const nextTick = this.ticks + 1;
      // Fetch ports before committing anything, so a rejection here leaves
      // the previous snapshot (descendants/ports/current) untouched.
      const hasDescendants =
        [...firstComputation.os.values()].some((rows) => rows.length > 0) ||
        [...firstComputation.managed.values()].some((entry) => entry.rows.length > 0);
      let nextPorts = this.ports;
      if (observedRoots.size === 0 || !hasDescendants) nextPorts = new Map();
      else if (sawNew || nextTick % PORT_SCAN_EVERY === 1)
        nextPorts = (await this.d.listListeningPorts()) ?? this.ports;
      // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- Disposal can occur during port discovery.
      if (this.disposed || !rootsUnchanged()) return;

      const prunedRoots = this.pruneDeadRoots(table, observedRoots);
      const finalComputation = prunedRoots ? this.computeDescendants(table) : firstComputation;
      this.ticks = nextTick;
      this.ports = nextPorts;
      this.descendants.clear();
      for (const [id, rows] of finalComputation.os) this.descendants.set(id, rows);
      this.managedDescendants.clear();
      for (const [id, entry] of finalComputation.managed) this.managedDescendants.set(id, entry);
      this.lastScanFailed = false;
      toPublish = new Map(
        [...finalComputation.os].map(([id, rows]) => {
          const managed = finalComputation.managed.get(id);
          const managedIds = new Map<number, string>();
          if (managed) {
            for (const [pid, owner] of managed.rootByPid) {
              managedIds.set(pid, owner.root.managedId);
            }
          }
          return [id, { rows: [...rows, ...(managed?.rows ?? [])], managedIds }];
        }),
      );
    } catch (error) {
      // Keep the previous snapshot untouched; warn once per outage instead
      // of spamming a log line on every 2s tick.
      if (!this.lastScanFailed) {
        this.lastScanFailed = true;
        console.warn('AgentProcessMonitor: scan failed, keeping previous snapshot', error);
      }
    }
    if (!toPublish) return;
    this.persistSnapshot();
    for (const [appSessionId, { rows, managedIds }] of toPublish) {
      this.publish(
        appSessionId,
        visibleProcesses(this.rowsForPresentation(rows), now, this.ports, managedIds),
      );
    }
  }

  private publish(appSessionId: string, processes: AgentProcess[]): void {
    const previous = this.published.get(appSessionId);
    this.current.set(appSessionId, processes);
    if (previous === undefined || !sameProcessList(previous, processes)) {
      try {
        this.d.emit(appSessionId, processes);
      } catch (error) {
        // Keep the authoritative snapshot; only delivery is retried.
        if (!this.lastPublishFailed) {
          this.lastPublishFailed = true;
          console.warn('AgentProcessMonitor: emit failed, will retry next scan', error);
        }
        this.arm();
        return;
      }
      this.published.set(appSessionId, processes);
      this.lastPublishFailed = false;
    }
    if (
      processes.length === 0 &&
      ![...this.roots.values()].some((root) => root.appSessionId === appSessionId)
    ) {
      this.current.delete(appSessionId);
      this.published.delete(appSessionId);
    }
  }

  private persistSnapshot(): void {
    const snapshot = JSON.stringify(this.snapshotPids());
    this.snapshotDirty = snapshot !== this.persistedSnapshot;
    if (!this.snapshotDirty) return;
    try {
      this.d.onSnapshotChanged?.();
      this.persistedSnapshot = snapshot;
      this.snapshotDirty = false;
    } catch (error) {
      console.warn('AgentProcessMonitor: could not persist process snapshot, will retry', error);
      this.arm();
    }
  }

  // Provider roots can exit unexpectedly too. Never attach a reused PID.
  private pruneDeadRoots(
    table: readonly ProcessRecord[],
    observedRoots: ReadonlyMap<number, TrackedRoot>,
  ): boolean {
    const byPid = new Map(table.map((row) => [row.pid, row] as const));
    const orphaned = new Set<string>();
    for (const [pid, root] of observedRoots) {
      if (this.roots.get(pid) !== root) continue;
      const live = byPid.get(pid);
      if (live !== undefined && matchesRoot(root, live)) {
        root.startedAt ??= live.startedAt;
        continue;
      }
      this.roots.delete(pid);
      if (isManagedRoot(root)) this.pruneManagedRoot(root.appSessionId, root);
      this.startTimeByPid.delete(pid);
      orphaned.add(root.appSessionId);
    }
    // Same cleanup `untrack` does: a session whose last root just died must
    // stop reporting the processes that root used to own.
    for (const appSessionId of orphaned) this.dropIfRootless(appSessionId);
    return orphaned.size > 0;
  }
}
