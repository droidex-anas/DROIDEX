import { useId, useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';
import type { ChildSessionSummary, ModelInfo, ProviderKind } from '@droidex/protocol';
import type { ChildSessionActivity, ChildSessionTarget } from '../../lib/childSessions';
import type { ChildStreamSnapshot } from '../../lib/childSessionStream';
import { AgentSummaryLine } from './AgentSummaryLine';
import { agentDisclosureMotion, AgentRowList, foldedAgentRows } from './AgentRowList';
import { agentMonitorMeta, agentMonitorTitle } from './agentMonitorModel';
import { useAgentWave } from './useAgentWave';
import { Card } from '../ui/Card';
import { useViewportLayout } from '../../hooks/useViewportLayout';

/* The agent monitor: one card for a turn's agents, whichever harness ran them.
   Collapsed it is a header strip over a summary line; expanding glides the
   summary's count pills into the rows they stand for and staggers the rows in
   behind them. The header states the wave's lifecycle, so no line brackets the
   card in the transcript. MessageFeed only renders the
   card when the caller passes its data, so Mission Control keeps its per-spawn
   lines. */

export interface AgentMonitorData {
  sessions: ChildSessionSummary[];
  models: ModelInfo[];
  snapshots?: ReadonlyMap<string, ChildStreamSnapshot>;
  // The session's harness, which names its own top reasoning level.
  provider?: ProviderKind;
}

export function AgentMonitorCard({
  sessions,
  models,
  snapshots,
  provider,
  live = false,
  onOpen,
  activity,
}: AgentMonitorData & {
  // True while this wave's turn is still streaming. Confirmed running children
  // keep counting after it ends; this only owns launches no child has confirmed yet.
  live?: boolean;
  onOpen?: (child: ChildSessionSummary) => void;
  activity?: (target: ChildSessionTarget) => ChildSessionActivity | undefined;
}) {
  const [expanded, setExpanded] = useState(false);
  const [showAllRows, setShowAllRows] = useState(false);
  // A phone skips the height travel and the pill morph as reduced motion does:
  // both lay the transcript out again on every frame.
  const { phone } = useViewportLayout();
  const reduceMotion = useReducedMotion() === true || phone;
  const bodyId = useId();
  const morphId = useId();
  const wave = useAgentWave({
    sessions,
    models,
    live,
    ...(provider !== undefined ? { provider } : {}),
    ...(activity !== undefined ? { activity } : {}),
    ...(snapshots !== undefined ? { snapshots } : {}),
  });

  if (wave.rows.length === 0) return null;

  // A running wave is open: the card exists to show what the agents are doing.
  const showRows = expanded || wave.inFlight;
  const visibleRows = foldedAgentRows(wave.rows, showAllRows);

  return (
    <Card
      elevation="flat"
      data-testid="agent-monitor-card"
      onKeyDown={(event) => {
        if (event.key === 'Escape') setExpanded(false);
      }}
      className="w-full"
    >
      <button
        type="button"
        onClick={() => {
          setExpanded((value) => !value);
        }}
        aria-expanded={showRows}
        aria-controls={bodyId}
        className="group block w-full text-left"
      >
        <span className="flex items-center justify-between gap-3 bg-elevated/50 px-4 py-2.5 transition-colors duration-150 ease-out group-hover:bg-elevated">
          <span className="truncate text-body-strong text-secondary transition-colors duration-150 ease-out group-hover:text-primary">
            {agentMonitorTitle(wave.rows)}
          </span>
          <span className="shrink-0 truncate text-caption tabular-nums text-muted">
            {agentMonitorMeta({
              counts: wave.counts,
              total: wave.rows.length,
              inFlight: wave.inFlight,
            })}
          </span>
        </span>
        <AgentSummaryLine
          wave={wave}
          showCounts={!showRows}
          className="px-4 pb-3 pt-2.5"
          {...(reduceMotion ? {} : { morphId })}
        />
      </button>
      <AnimatePresence initial={false}>
        {showRows ? (
          <motion.div
            key="rows"
            id={bodyId}
            {...agentDisclosureMotion(reduceMotion)}
            className="overflow-hidden"
          >
            <AgentRowList
              rows={visibleRows}
              elapsedMs={wave.elapsedMs}
              reduceMotion={reduceMotion}
              foldedCount={wave.rows.length - visibleRows.length}
              onShowAll={() => {
                setShowAllRows(true);
              }}
              {...(provider !== undefined ? { provider } : {})}
              {...(reduceMotion ? {} : { morphId })}
              {...(onOpen !== undefined ? { onOpen } : {})}
            />
          </motion.div>
        ) : null}
      </AnimatePresence>
    </Card>
  );
}
