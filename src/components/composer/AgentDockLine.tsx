import { useId, useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';
import type { ChildSessionSummary, ModelInfo, ProviderKind } from '@droidex/protocol';
import { agentDisclosureMotion, AgentRowList, foldedAgentRows } from '../agents/AgentRowList';
import { inlineCardMotion } from '../inlineCardMotion';
import { AgentSummaryLine } from '../agents/AgentSummaryLine';
import { agentMonitorTitle } from '../agents/agentMonitorModel';
import { useAgentWave } from '../agents/useAgentWave';
import { useViewportLayout } from '../../hooks/useViewportLayout';

/* The monitor's collapsed line, docked under the plan steps while the wave
   runs. Clicking expands the same rows in place; Esc collapses it. It leaves
   with the wave — the transcript card keeps the final state. */

export function AgentDockLine({
  sessions,
  models,
  provider,
  expanded,
  onExpandedChange,
  onOpen,
}: {
  sessions: readonly ChildSessionSummary[];
  models: readonly ModelInfo[];
  provider?: ProviderKind;
  expanded: boolean;
  onExpandedChange: (expanded: boolean) => void;
  onOpen?: (child: ChildSessionSummary) => void;
}) {
  const [showAllRows, setShowAllRows] = useState(false);
  // A phone skips the height and layout morphs, as AgentMonitorCard does.
  const { phone } = useViewportLayout();
  const reduceMotion = useReducedMotion() === true || phone;
  const bodyId = useId();
  const morphId = useId();
  const wave = useAgentWave({
    sessions,
    models,
    live: true,
    ...(provider !== undefined ? { provider } : {}),
  });
  const visibleRows = foldedAgentRows(wave.rows, showAllRows);

  return (
    <motion.div
      key="agent-dock-line"
      {...inlineCardMotion(reduceMotion)}
      onKeyDown={(event) => {
        if (event.key === 'Escape') onExpandedChange(false);
      }}
      data-testid="agent-dock-line"
      className="relative z-0 mx-5 -mb-3 min-w-0 overflow-hidden rounded-t-xl bg-surface pb-4 shadow-sm"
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
          <span className="shrink-0 text-label text-secondary">{agentMonitorTitle(wave.rows)}</span>
          <AgentSummaryLine
            wave={wave}
            showCounts={!expanded}
            className="min-w-0 flex-1"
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
    </motion.div>
  );
}
