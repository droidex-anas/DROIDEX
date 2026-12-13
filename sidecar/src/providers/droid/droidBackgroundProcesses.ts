import { extractNotification } from '../../normalize.js';
import type { FactorySession } from '../../DroidRuntime.js';
import type { ProviderProcess } from '../session.js';

interface BackgroundProcessEntry {
  readonly id: string;
  readonly command: string;
  readonly startedAt: number;
}

function sameBackgroundProcesses(
  left: ReadonlyMap<number, BackgroundProcessEntry>,
  right: ReadonlyMap<number, BackgroundProcessEntry>,
): boolean {
  if (left.size !== right.size) return false;
  for (const [pid, entry] of left) {
    const other = right.get(pid);
    if (
      other?.id !== entry.id ||
      other.command !== entry.command ||
      other.startedAt !== entry.startedAt
    ) {
      return false;
    }
  }
  return true;
}

function parseBackgroundProcesses(snapshot: unknown): Map<number, BackgroundProcessEntry> | null {
  if (!snapshot || typeof snapshot !== 'object' || !('processes' in snapshot)) return null;
  const rawList = (snapshot as { processes?: unknown }).processes;
  if (!Array.isArray(rawList)) return null;
  const next = new Map<number, BackgroundProcessEntry>();
  for (const item of rawList as unknown[]) {
    if (!item || typeof item !== 'object') continue;
    const record = item as {
      id?: unknown;
      pid?: unknown;
      command?: unknown;
      startedAtMs?: unknown;
    };
    if (typeof record.id !== 'string' || record.id.trim().length === 0) continue;
    if (typeof record.pid !== 'number' || !Number.isInteger(record.pid) || record.pid <= 0) {
      continue;
    }
    // Without the daemon's spawn timestamp, AgentProcessMonitor cannot match
    // the OS process table entry safely on scans.
    if (
      typeof record.startedAtMs !== 'number' ||
      !Number.isFinite(record.startedAtMs) ||
      record.startedAtMs <= 0
    ) {
      continue;
    }
    next.set(record.pid, {
      id: record.id.trim(),
      command: typeof record.command === 'string' ? record.command : '',
      startedAt: record.startedAtMs,
    });
  }
  return next;
}

export function killDroidBackgroundProcess(
  session: FactorySession,
): (processId: string) => Promise<boolean> {
  return async (processId: string): Promise<boolean> => {
    if (!session.killBackgroundProcess) {
      throw new Error('Session does not support terminating daemon background processes.');
    }
    const result = await session.killBackgroundProcess(processId);
    return result.killed;
  };
}

// Tracks per-session background work processes reported by the shared Droid
// daemon without exposing the shared daemon PID itself.
export class DroidBackgroundProcesses {
  private entries = new Map<number, BackgroundProcessEntry>();
  private readonly listeners = new Set<(roots: readonly ProviderProcess[]) => void>();
  private closed = false;

  constructor(
    initialSnapshot?: unknown,
    private readonly killProcess?: (processId: string) => Promise<boolean>,
  ) {
    this.apply(initialSnapshot);
  }

  onRootsChanged(listener: (roots: readonly ProviderProcess[]) => void): () => void {
    if (!this.closed) this.listeners.add(listener);
    listener(this.roots());
    return () => {
      this.listeners.delete(listener);
    };
  }

  observeNotification(note: Record<string, unknown>): boolean {
    const raw = extractNotification(note);
    if (
      !raw ||
      typeof raw !== 'object' ||
      !('type' in raw) ||
      raw.type !== 'background_processes_changed'
    ) {
      return false;
    }
    this.apply(raw);
    return true;
  }

  apply(snapshot: unknown): void {
    if (this.closed) return;
    const next = parseBackgroundProcesses(snapshot);
    if (!next || sameBackgroundProcesses(this.entries, next)) return;
    this.entries = next;
    const roots = this.roots();
    for (const listener of this.listeners) listener(roots);
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.entries.clear();
    const listeners = [...this.listeners];
    this.listeners.clear();
    for (const listener of listeners) listener([]);
  }

  private roots(): ProviderProcess[] {
    if (this.closed) return [];
    const kill = this.killProcess;
    const roots: ProviderProcess[] = [];
    for (const [pid, entry] of this.entries) {
      const expectedStart = entry.startedAt;
      const processId = entry.id;
      roots.push({
        pid,
        startedAt: expectedStart,
        ...(entry.command ? { displayCommand: entry.command } : {}),
        ...(kill ? { terminate: () => kill(processId) } : {}),
        isAlive: () =>
          !this.closed &&
          this.entries.get(pid)?.id === processId &&
          this.entries.get(pid)?.startedAt === expectedStart,
      });
    }
    return roots;
  }
}

export function subscribeDroidBackgroundProcesses(
  session: FactorySession,
  onRoots: (roots: readonly ProviderProcess[]) => void,
): () => void {
  const tracker = new DroidBackgroundProcesses(
    session.initResult.backgroundProcesses,
    killDroidBackgroundProcess(session),
  );
  const stopRoots = tracker.onRootsChanged(onRoots);
  const stopNotes = session.onNotification((note) => {
    tracker.observeNotification(note);
  });
  let stopped = false;
  return () => {
    if (stopped) return;
    stopped = true;
    stopNotes();
    stopRoots();
    tracker.close();
  };
}
