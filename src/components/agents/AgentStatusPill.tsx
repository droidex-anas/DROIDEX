import { motion } from 'framer-motion';
import { AGENT_STATUS_LABEL, type AgentStatus } from '../../lib/childSessions';

// Done is a raised chip rather than a tint: a finished agent should read as
// settled, not as another coloured state competing with the live ones. Failed
// keeps a tint, because it is the one ending worth looking at.
const PILL_TONE: Record<AgentStatus, string> = {
  running: 'bg-success/15 text-success',
  pending: 'bg-active/60 text-muted',
  queued: 'bg-active/60 text-muted',
  failed: 'bg-danger/15 text-danger',
  paused: 'bg-active/60 text-secondary',
  completed: 'bg-elevated text-primary',
};

// The count pills on the summary line and the status pill on a row are the same
// chip: expanding the card glides one into the other (see AgentRowList).
export function AgentStatusPill({
  status,
  count,
  layoutId,
}: {
  status: AgentStatus;
  count?: number;
  layoutId?: string;
}) {
  return (
    <motion.span
      {...(layoutId !== undefined ? { layoutId } : {})}
      data-testid="agent-status-pill"
      data-status={status}
      className={`inline-flex shrink-0 items-center whitespace-nowrap rounded-full px-2.5 py-0.5 text-label tabular-nums ${PILL_TONE[status]}`}
    >
      {count != null ? `${String(count)} ` : ''}
      {AGENT_STATUS_LABEL[status]}
    </motion.span>
  );
}
