import { useEffect, useState } from 'react';
import type { ChildSessionSummary, ModelInfo, ProviderKind } from '@droidex/protocol';
import type { ChildSessionActivity, ChildSessionTarget } from '../../lib/childSessions';
import type { ChildStreamSnapshot } from '../../lib/childSessionStream';
import {
  agentWaveProgress,
  agentWaveTimeMs,
  buildAgentRows,
  countAgentStatuses,
  type AgentRow,
  type AgentStatusCounts,
} from './agentMonitorModel';
import { useDocumentVisible } from '../../hooks/useDocumentVisible';

export interface AgentWave {
  rows: AgentRow[];
  counts: AgentStatusCounts;
  // Row key → elapsed, frozen at the moment the row settled.
  elapsedMs: ReadonlyMap<string, number>;
  progress: number;
  timeMs?: number;
  // Something in this wave is still expected to report back.
  inFlight: boolean;
  // The clock the row timers were read against, so callers that render "x ago"
  // resolve it against the same instant the elapsed values used.
  now: number;
}

// Everything the monitor card and its docked line show about one wave. Both
// surfaces derive it from the same rows, so they can never disagree about how
// many agents are running or how long the wave has taken.
export function useAgentWave(input: {
  sessions: readonly ChildSessionSummary[];
  models: readonly ModelInfo[];
  live: boolean;
  activity?: (target: ChildSessionTarget) => ChildSessionActivity | undefined;
  snapshots?: ReadonlyMap<string, ChildStreamSnapshot>;
  provider?: ProviderKind;
}): AgentWave {
  const rows = buildAgentRows(
    input.sessions,
    input.models,
    input.activity,
    input.snapshots,
    input.provider,
  );
  const counts = countAgentStatuses(rows);
  // Paused is ambiguous in the protocol: it can mean awaiting approval, but it
  // also marks interrupted and restored children that nothing is driving. Only
  // running children can keep a clock alive on their own.
  const hasConfirmedRunning = counts.running > 0;
  const now = useNow(hasConfirmedRunning);
  const elapsedMs = useAgentRowElapsed(rows, now);
  // A running child can outlive the turn that spawned it. Pending and queued
  // rows still need the turn's ownership: an interrupted or restored spawn must
  // not wait behind a settled fold forever.
  const inFlight = counts.running > 0 || (input.live && counts.pending + counts.queued > 0);
  const started = rows.map((row) => row.startedAt).filter((at): at is number => at != null);
  const lastSettledAt = rows.reduce<number | undefined>((last, row) => {
    const elapsed = elapsedMs.get(row.key);
    if (row.startedAt == null || elapsed == null) return last;
    const settledAt = row.startedAt + elapsed;
    return last == null || settledAt > last ? settledAt : last;
  }, undefined);
  const timeMs = agentWaveTimeMs({
    firstStartedAt: started.length > 0 ? Math.min(...started) : undefined,
    lastSettledAt,
    inFlight,
    hasConfirmedRunning,
    now,
  });
  return {
    rows,
    counts,
    elapsedMs,
    progress: agentWaveProgress(counts, rows.length),
    ...(timeMs !== undefined ? { timeMs } : {}),
    inFlight,
    now,
  };
}

// One second tick, and only while something is actually running in a visible
// window: a settled wave must never keep the app rendering once a second.
function useNow(active: boolean): number {
  const visible = useDocumentVisible();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active || !visible) return;
    setNow(Date.now());
    const id = setInterval(() => {
      setNow(Date.now());
    }, 1000);
    return () => {
      clearInterval(id);
    };
  }, [active, visible]);
  return now;
}

// A row that stops running freezes at the moment it settled, so reopening the
// transcript later shows what the agent took, not how long ago it ran. A row
// this window never watched can still report the run the sidecar recorded; one
// with neither has no honest duration to report at all.
function useAgentRowElapsed(rows: readonly AgentRow[], now: number): ReadonlyMap<string, number> {
  const [observed, setObserved] = useState<ReadonlyMap<string, number | undefined>>(
    () => new Map(),
  );
  useEffect(() => {
    setObserved((previous) => {
      let next: Map<string, number | undefined> | undefined;
      for (const row of rows) {
        const ticking = row.status === 'running' && !row.queued;
        if (ticking) {
          if (!previous.has(row.key)) (next ??= new Map(previous)).set(row.key, undefined);
        } else if (
          previous.has(row.key) &&
          previous.get(row.key) == null &&
          row.startedAt != null
        ) {
          (next ??= new Map(previous)).set(row.key, Math.max(0, Date.now() - row.startedAt));
        }
      }
      return next ?? previous;
    });
  }, [rows]);

  const elapsed = new Map<string, number>();
  for (const row of rows) {
    if (row.startedAt == null || row.queued || row.status === 'pending') continue;
    if (row.status !== 'running') {
      const frozen = observed.get(row.key);
      if (observed.has(row.key)) elapsed.set(row.key, frozen ?? Math.max(0, now - row.startedAt));
      else if (row.settledAt != null)
        elapsed.set(row.key, Math.max(0, row.settledAt - row.startedAt));
      continue;
    }
    elapsed.set(row.key, Math.max(0, now - row.startedAt));
  }
  return elapsed;
}
