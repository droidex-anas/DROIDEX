import { useId, useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';
import { agentDisclosureMotion, AgentRowList } from '../agents/AgentRowList';
import { inlineCardMotion } from '../inlineCardMotion';
import { AgentSummaryLine } from '../agents/AgentSummaryLine';
import {
  agentMonitorTitle,
  agentWave,
  foldAgentRows,
  type AgentRow,
} from '../agents/agentMonitorModel';
import { useViewportLayout } from '../../hooks/useViewportLayout';

/* The agent monitor: one collapsed line docked above the composer while agents
   work. Clicking expands the rows in place; Esc collapses it. It leaves with
   the last of them. */

// Past this many, agents that stopped wait behind "Show more".
const VISIBLE_ROW_LIMIT = 8;

export function AgentDockLine({
  rows,
  expanded,
  onExpandedChange,
  onOpen,
}: {
  rows: readonly AgentRow[];
  expanded: boolean;
  onExpandedChange: (expanded: boolean) => void;
  onOpen: (childSessionId: string) => void;
}) {
  const [showAllRows, setShowAllRows] = useState(false);
  // A phone skips the height and layout morphs, as AgentMonitorCard does.
  const { phone } = useViewportLayout();
  const reduceMotion = useReducedMotion() === true || phone;
  const bodyId = useId();
  const morphId = useId();
  const visibleRows = showAllRows ? rows : foldAgentRows(rows, VISIBLE_ROW_LIMIT);
  const title = agentMonitorTitle(rows);

  return (
    <motion.div
      key="agent-dock-line"
      {...inlineCardMotion(reduceMotion)}
      onKeyDown={(event) => {
        if (event.key === 'Escape') onExpandedChange(false);
      }}
      data-testid="agent-dock-line"
      className="relative z-0 mx-5 -mb-3 min-w-0 overflow-hidden rounded-t-lg bg-surface pb-4 shadow-sm [container-type:inline-size]"
    >
      <button
        type="button"
        onClick={() => {
          onExpandedChange(!expanded);
        }}
        aria-expanded={expanded}
        aria-controls={bodyId}
        className="block w-full text-left transition-colors hover:bg-elevated"
      >
        <span className="flex items-center gap-2 px-4 py-2">
          <span title={title} className="max-w-40 shrink-0 truncate text-label text-secondary">
            {title}
          </span>
          <AgentSummaryLine
            wave={agentWave(rows)}
            showCounts={!expanded}
            {...(reduceMotion ? {} : { morphId })}
          />
        </span>
      </button>
      <AnimatePresence initial={false}>
        {expanded ? (
          <motion.div
            key="rows"
            id={bodyId}
            {...agentDisclosureMotion(reduceMotion)}
            className="scrollbar-gutter-auto overflow-y-auto"
            style={{ maxHeight: 'min(40vh, 320px)' }}
          >
            <AgentRowList
              rows={visibleRows}
              reduceMotion={reduceMotion}
              foldedCount={rows.length - visibleRows.length}
              onShowAll={() => {
                setShowAllRows(true);
              }}
              {...(reduceMotion ? {} : { morphId })}
              onOpen={onOpen}
            />
          </motion.div>
        ) : null}
      </AnimatePresence>
    </motion.div>
  );
}
