import { motion, stagger } from 'framer-motion';
import { AgentRow } from './AgentRow';
import { agentCardSections, type AgentRow as AgentRowModel } from './agentMonitorModel';
import type { AgentStatus } from '../../lib/childSessions';
import { EASE_SMOOTH_OUT } from '../../lib/motion';

/* The expanded rows of the docked card. It is read in the order the turn spawned
   its agents, so it never reorders them: a workflow labels its rows with their
   phase, and a plain wave on its own has no labels at all. */

// The body opens a touch slower than the app's standard disclosure, because the
// count pills have to travel to their rows inside it; each row then lands one
// stagger apart behind them.
const AGENT_BODY_DURATION_S = 0.28;
const AGENT_ROW_STAGGER_S = 0.04;

/** Motion for the card's disclosure. Reduced motion drops the height travel and
    keeps a plain opacity swap, the same trade the inline cards make. */
export function agentDisclosureMotion(reduceMotion: boolean) {
  if (reduceMotion) {
    return {
      initial: { opacity: 0 },
      animate: { opacity: 1 },
      exit: { opacity: 0 },
      transition: { duration: 0.15 },
    };
  }
  return {
    initial: { height: 0, opacity: 0 },
    animate: { height: 'auto' as const, opacity: 1 },
    exit: { height: 0, opacity: 0 },
    transition: { duration: AGENT_BODY_DURATION_S, ease: EASE_SMOOTH_OUT },
  };
}

export function AgentRowList({
  rows,
  reduceMotion,
  morphId,
  onOpen,
  onShowAll,
  foldedCount,
}: {
  rows: readonly AgentRowModel[];
  reduceMotion: boolean;
  // Present only while the collapsed pills can glide into these rows.
  morphId?: string;
  onOpen: (childSessionId: string) => void;
  onShowAll: () => void;
  foldedCount: number;
}) {
  // The first row of a status is where that status's count pill lands.
  const landingRows = new Map<AgentStatus, AgentRowModel>();
  for (const row of rows) if (!landingRows.has(row.status)) landingRows.set(row.status, row);

  return (
    <>
      {agentCardSections(rows).map((section) => (
        <div key={section.key}>
          {section.label ? (
            <div data-testid="agent-section-label" className="px-4 pb-1 pt-2 text-label text-muted">
              {section.label}
            </div>
          ) : null}
          <motion.ul
            initial={reduceMotion ? false : 'hidden'}
            animate="show"
            variants={{ show: { transition: { delayChildren: stagger(AGENT_ROW_STAGGER_S) } } }}
            transition={{ duration: 0.2, ease: EASE_SMOOTH_OUT }}
            className="px-2 pb-1.5"
          >
            {section.rows.map((row) => (
              <AgentRow
                key={row.child.childSessionId}
                {...row}
                {...(morphId !== undefined && landingRows.get(row.status) === row
                  ? { pillLayoutId: `${morphId}:${row.status}` }
                  : {})}
                onOpen={onOpen}
              />
            ))}
          </motion.ul>
        </div>
      ))}
      {foldedCount > 0 ? (
        <button
          type="button"
          onClick={onShowAll}
          className="w-full px-4 pb-3 pt-1 text-left text-label tabular-nums text-muted transition-colors hover:text-secondary"
        >
          Show {foldedCount} more {foldedCount === 1 ? 'agent' : 'agents'}
        </button>
      ) : null}
    </>
  );
}
