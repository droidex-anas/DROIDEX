import { memo } from 'react';
import { motion } from 'framer-motion';
import { isPendingChildPlaceholder } from '../../lib/childSessions';
import { hasUltraColor } from '../../lib/reasoningEffort';
import { ModelIcon } from '../ModelIcon';
import { AgentElapsed } from './AgentElapsed';
import { AgentStatusPill } from './AgentStatusPill';
import { useAgentStep } from './useAgentStep';
import type { AgentRow as AgentRowModel } from './agentMonitorModel';

// The ultra level gets the reasoning colour the model picker already uses for it;
// every other level stays the neutral chip.
export function AgentEffortChip({ name, ultra }: { name: string; ultra: boolean }) {
  return (
    <span
      className={`shrink-0 rounded-md px-1.5 py-0.5 text-caption font-medium capitalize ${
        ultra ? 'bg-ultra/15 text-ultra' : 'bg-active/60 text-secondary'
      }`}
    >
      {name}
    </span>
  );
}

// Props are the row's own fields, not the row: the list is rebuilt whenever any
// agent reports, and memo must see that this one did not.
type AgentRowProps = AgentRowModel & {
  // The pill that glides out of the summary line when the card expands; only
  // the first row of each status carries one.
  pillLayoutId?: string;
  onOpen: (childSessionId: string) => void;
};

/* One agent on the card: what runs it, who it is and the step it is on, then its
   model, its state and its time in columns that line up down the card. */
export const AgentRow = memo(function AgentRow({
  child,
  status,
  name,
  modelName,
  effortName,
  mark,
  pillLayoutId,
  onOpen,
}: AgentRowProps) {
  const step = useAgentStep(child);
  const unopened = isPendingChildPlaceholder(child);
  return (
    <motion.li
      data-testid="agent-row"
      data-child-session-id={child.childSessionId}
      data-stream-fidelity={child.streamFidelity}
      variants={{ hidden: { opacity: 0, y: 6 }, show: { opacity: 1, y: 0 } }}
    >
      <button
        type="button"
        disabled={unopened}
        onClick={() => {
          onOpen(child.childSessionId);
        }}
        title={unopened ? name : `Open ${name}\nChild ID: ${child.childSessionId}`}
        className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors enabled:hover:bg-active/40 disabled:cursor-default"
      >
        <ModelIcon provider={mark} size={16} />
        {/* The name takes the width it needs, and gives way only to keep a step in view. */}
        <span className="min-w-0 truncate text-body-strong text-primary">{name}</span>
        <span
          title={step}
          className={`flex-1 truncate text-body text-muted ${step ? 'min-w-24' : 'min-w-0'}`}
        >
          {step}
        </span>
        <span className="hidden shrink-0 items-center gap-2 text-caption text-muted [@container(min-width:600px)]:flex">
          {modelName}
          {effortName ? (
            <AgentEffortChip name={effortName} ultra={hasUltraColor(child.reasoningEffort)} />
          ) : null}
        </span>
        <AgentStatusPill
          status={status}
          {...(pillLayoutId !== undefined ? { layoutId: pillLayoutId } : {})}
        />
        <span className="w-14 shrink-0 text-right text-caption tabular-nums text-muted">
          <AgentElapsed agent={child} />
        </span>
      </button>
    </motion.li>
  );
});
