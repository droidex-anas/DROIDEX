import { memo, useState } from 'react';
import { LayoutGroup, motion, useReducedMotion } from 'framer-motion';
import { useRelativeTimeNow } from '../../hooks/useRelativeTimeNow';
import { AGENT_STATUS_LABEL, isPendingChildPlaceholder } from '../../lib/childSessions';
import { EASE_SMOOTH_OUT } from '../../lib/motion';
import { pauseAnimationsWhenOffscreen } from '../../lib/offscreenAnimations';
import { formatRelativeTime } from '../../lib/time';
import { AgentAvatar } from '../AgentAvatar';
import { INLINE_CARD_DURATION_S } from '../inlineCardMotion';
import { AgentElapsed } from './AgentElapsed';
import { AgentPaneExpand } from './AgentPaneExpand';
import {
  agentListSections,
  foldAgentRows,
  isLiveAgentStatus,
  type AgentRow,
} from './agentMonitorModel';
import { useAgentStep } from './useAgentStep';
import { cn } from '../ui/cn';
import { rowFill } from '../ui/Row';

/* The Subagents tab's list. A workflow groups its rows under its own phases;
   anything else splits into Active and Done. An agent at work carries what it is
   doing and its live timer; one that finished only says how long ago it stopped,
   because that is all anyone scans it for.

   A row keeps one shared layout identity across the groups, so an agent that
   finishes slides from Active to Done instead of blinking out of one list and
   into the other. */

const SECTION_VISIBLE_LIMIT = 10;

export function AgentPaneList({
  rows,
  onOpenAgent,
  expanded,
  onToggleExpanded,
}: {
  rows: readonly AgentRow[];
  onOpenAgent: (childSessionId: string) => void;
  expanded: boolean;
  onToggleExpanded: () => void;
}) {
  const [expandedSections, setExpandedSections] = useState<ReadonlySet<string>>(() => new Set());
  const reduceMotion = useReducedMotion() === true;
  const now = useRelativeTimeNow();
  const sections = agentListSections(rows).map((section) => ({
    ...section,
    visible: expandedSections.has(section.key)
      ? section.rows
      : foldAgentRows(section.rows, SECTION_VISIBLE_LIMIT),
  }));
  // Rows are measured only when one of them moves, not each time an agent reports.
  const order = sections
    .map(({ key, visible }) => [key, ...visible.map((row) => row.child.childSessionId)])
    .join();

  return (
    <div
      data-testid="agent-pane-list"
      className="relative min-h-0 flex-1 overflow-y-auto pb-3 pl-2 pr-0.5"
    >
      {/* Shares the first group's label row, so the list spends no row on it. */}
      <div className="absolute right-0.5 top-3 z-10">
        <AgentPaneExpand expanded={expanded} onToggle={onToggleExpanded} />
      </div>
      <LayoutGroup>
        {sections.map((section) => {
          const hidden = section.rows.length - section.visible.length;
          return (
            <div key={section.key}>
              <motion.div
                layout={!reduceMotion}
                layoutDependency={order}
                className="truncate px-3 pb-1.5 pr-12 pt-5 text-label tabular-nums text-muted"
              >
                {section.label} · {section.rows.length}
              </motion.div>
              {section.rows.length === 0 ? (
                <div className="px-3 py-2 text-body text-muted">No active subagents</div>
              ) : null}
              {section.visible.map((row) => (
                <motion.div
                  key={row.child.childSessionId}
                  layout={!reduceMotion}
                  layoutDependency={order}
                  layoutId={reduceMotion ? undefined : `agent-list:${row.child.childSessionId}`}
                  transition={{ duration: INLINE_CARD_DURATION_S, ease: EASE_SMOOTH_OUT }}
                >
                  <AgentListRow
                    child={row.child}
                    status={row.status}
                    name={row.name}
                    endedAgo={isLiveAgentStatus(row.status) ? undefined : endedAgo(row, now)}
                    onOpen={onOpenAgent}
                  />
                </motion.div>
              ))}
              {hidden > 0 ? (
                <button
                  type="button"
                  onClick={() => {
                    setExpandedSections((current) => new Set(current).add(section.key));
                  }}
                  className={`min-h-control-md w-full px-3 text-left text-body tabular-nums text-muted transition-colors hover:text-secondary ${rowFill(false)}`}
                >
                  Show {hidden} more
                </button>
              ) : null}
            </div>
          );
        })}
      </LayoutGroup>
    </div>
  );
}

const AgentListRow = memo(function AgentListRow({
  child,
  status,
  name,
  endedAgo,
  onOpen,
}: Pick<AgentRow, 'child' | 'status' | 'name'> & {
  // Absent while the agent is at work, whose time still runs.
  endedAgo: string | undefined;
  onOpen: (childSessionId: string) => void;
}) {
  const detail = stateLine(status, useAgentStep(child));
  const pending = isPendingChildPlaceholder(child);
  return (
    <button
      ref={pauseAnimationsWhenOffscreen}
      type="button"
      data-testid="agent-pane-row"
      data-child-session-id={child.childSessionId}
      disabled={pending}
      onClick={() => {
        onOpen(child.childSessionId);
      }}
      title={name}
      className={cn(
        'flex w-full items-center gap-3 px-3 py-2.5 text-left disabled:cursor-default',
        !pending && rowFill(false),
      )}
    >
      {/* One harness runs every agent of a chat, so its mark would say nothing
          here: each agent carries its own creature, the one the context panel
          already gives it. */}
      <AgentAvatar seed={child.childSessionId} size={20} working={status === 'running'} />
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-body-lg font-medium text-primary">{name}</span>
        {detail ? <span className="truncate text-label text-muted">{detail}</span> : null}
      </span>
      <span className="shrink-0 text-caption tabular-nums text-muted">
        {endedAgo ?? <AgentElapsed agent={child} />}
      </span>
    </button>
  );
});

// The line under a name. An agent that finished needs none; one that ended any
// other way says so, since it sits among those that did.
function stateLine(status: AgentRow['status'], step: string): string {
  if (status === 'completed') return '';
  if (status === 'failed' && step) return `${AGENT_STATUS_LABEL.failed} · ${step}`;
  return step || AGENT_STATUS_LABEL[status];
}

// For an agent that settled before the app recorded when, the start stands in: at
// the scale this reads at ("18h ago") it is the same answer.
function endedAgo({ child }: AgentRow, now: number): string {
  const endedAt = child.settledAt ?? child.startedAt;
  if (endedAt === undefined) return '';
  const relative = formatRelativeTime(endedAt, now);
  return relative === 'now' ? 'just now' : `${relative} ago`;
}
