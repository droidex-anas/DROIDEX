// Subagents section of the right context panel: one stable summary line — the
// agents' pixel-creature avatars beside how they stand — that opens a popover
// listing every agent. The section's height never depends on how many agents
// exist, so spawning a wave never reflows the Context panel.
import { useRef, useState } from 'react';
import { Check } from '@droidex/icons';
import {
  AGENT_STATUS_LABEL,
  childSessionMeta,
  isPendingChildPlaceholder,
  type AgentStatus,
} from '../lib/childSessions';
import { pauseAnimationsWhenOffscreen } from '../lib/offscreenAnimations';
import { AgentAvatar } from './AgentAvatar';
import { agentListSections, agentTally, type AgentRow } from './agents/agentMonitorModel';
import { Popover } from './ui/Popover';
import { RowCaret } from './ui/Row';
import { SectionHeader } from './ui/SectionHeader';

// Avatars on the summary line; the words beside them carry the count.
const STACK_LIMIT = 4;

function RowStatus({ status }: { status: AgentStatus }) {
  return (
    <span
      className={`flex shrink-0 items-center gap-1 text-caption ${
        status === 'running' ? 'text-secondary' : 'text-muted'
      }`}
    >
      {status === 'completed' && <Check className="h-3 w-3" strokeWidth={3} />}
      {AGENT_STATUS_LABEL[status]}
    </span>
  );
}

function SubagentPanelRow({
  row,
  onSelect,
}: {
  row: AgentRow;
  onSelect: (childSessionId: string) => void;
}) {
  const { child, name, modelName, effortName, status } = row;
  return (
    <button
      ref={pauseAnimationsWhenOffscreen}
      type="button"
      data-testid="subagent-row"
      data-child-session-id={child.childSessionId}
      // A spawn its harness has not reported on yet has no session to open.
      disabled={isPendingChildPlaceholder(child)}
      onClick={() => {
        onSelect(child.childSessionId);
      }}
      title={`${name}\n${childSessionMeta(child, status, modelName)}\nChild ID: ${child.childSessionId}`}
      className="group flex w-full items-center gap-2.5 rounded-md px-2.5 py-2 text-left transition-colors enabled:hover:bg-elevated/50 disabled:cursor-default"
    >
      <AgentAvatar seed={child.childSessionId} size={16} working={status === 'running'} />
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-body-strong text-secondary group-hover:text-primary">
          {name}
        </span>
        {modelName ? (
          <span className="truncate text-caption text-muted">
            {[modelName, effortName].filter(Boolean).join(' · ')}
          </span>
        ) : null}
      </span>
      <RowStatus status={status} />
    </button>
  );
}

export function SubagentsSection({
  rows,
  onSelect,
}: {
  rows: readonly AgentRow[];
  onSelect: (childSessionId: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const anchorRef = useRef<HTMLButtonElement>(null);
  // The pane's own order, so the two lists of the same agents agree.
  const ordered = agentListSections(rows).flatMap((section) => section.rows);
  const isWorking = rows.some((row) => row.status === 'running');

  return (
    <div ref={pauseAnimationsWhenOffscreen}>
      <SectionHeader inset title="Subagents" />
      <button
        ref={anchorRef}
        type="button"
        data-testid="subagents-summary"
        onClick={() => {
          setOpen((value) => !value);
        }}
        aria-expanded={open}
        aria-haspopup="dialog"
        className={`group flex w-full items-center gap-2.5 rounded-md px-3 py-2 text-left transition-colors ${
          open ? 'bg-elevated' : 'hover:bg-elevated/50'
        }`}
      >
        <span className="flex shrink-0 items-center gap-1">
          {ordered.slice(0, STACK_LIMIT).map((row) => (
            <AgentAvatar
              key={row.child.childSessionId}
              seed={row.child.childSessionId}
              size={16}
              working={row.status === 'running'}
            />
          ))}
        </span>
        <span className="min-w-0 flex-1 truncate text-body tabular-nums text-secondary">
          <span className={isWorking ? 'shimmer-text font-medium' : ''}>
            {agentTally(rows.map((row) => row.status))}
          </span>
        </span>
        <RowCaret open={open} />
      </button>

      <Popover
        open={open}
        onClose={() => {
          setOpen(false);
        }}
        anchorRef={anchorRef}
        label="Subagents"
        placement="bottom-end"
        width={264}
      >
        <div className="max-h-72 overflow-y-auto p-1.5">
          {ordered.map((row) => (
            <SubagentPanelRow
              key={row.child.childSessionId}
              row={row}
              onSelect={(childSessionId) => {
                onSelect(childSessionId);
                setOpen(false);
              }}
            />
          ))}
        </div>
      </Popover>
    </div>
  );
}
