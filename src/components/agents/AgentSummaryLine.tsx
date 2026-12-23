import { useSecondClock } from '../../hooks/useSecondClock';
import { AGENT_STATUS_ORDER } from '../../lib/childSessions';
import { formatDuration } from '../../lib/tools';
import { AgentStatusPill } from './AgentStatusPill';
import type { AgentWave } from './agentMonitorModel';

/* The card's one line: a progress bar, its percentage, the count pills, and how
   long the agents have been going. Rendered inside a button, so spans only. */

export function AgentSummaryLine({
  wave,
  showCounts,
  morphId,
}: {
  wave: AgentWave;
  // Collapsed only: expanded, each count pill has become a row's status pill.
  showCounts: boolean;
  morphId?: string;
}) {
  const percent = Math.round(wave.progress * 100);
  return (
    <span className="flex min-w-0 flex-1 items-center gap-2">
      <span className="h-1.5 min-w-0 flex-1 overflow-hidden rounded-full bg-active/60">
        <span
          data-testid="agent-progress"
          data-percent={percent}
          className="block h-full rounded-full bg-success motion-safe:transition-all motion-safe:duration-500"
          style={{ width: `${String(percent)}%` }}
        />
      </span>
      <span className="shrink-0 text-body-strong tabular-nums text-primary">{percent}%</span>
      {/* The counts sit where the rows keep their status pill, so expanding
          drops each one straight down into its row instead of across the card. */}
      {showCounts &&
        AGENT_STATUS_ORDER.map((status) =>
          wave.counts[status] > 0 ? (
            <AgentStatusPill
              key={status}
              status={status}
              count={wave.counts[status]}
              {...(morphId !== undefined ? { layoutId: `${morphId}:${status}` } : {})}
            />
          ) : null,
        )}
      <span className="min-w-14 shrink-0 whitespace-nowrap text-right text-caption tabular-nums text-muted">
        {wave.startedAt === undefined ? null : <WaveElapsed startedAt={wave.startedAt} />}
      </span>
    </span>
  );
}

function WaveElapsed({ startedAt }: { startedAt: number }) {
  return formatDuration(Math.max(0, useSecondClock(true) - startedAt));
}
