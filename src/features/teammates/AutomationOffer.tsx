import { useState } from 'react';
import type { Automation, AutomationProposal, Teammate } from '@droidex/protocol';
import { BotCard, OpensMark } from '../../components/bots/kit/BotCard';
import { StatusIcon, type BotStatus } from '../../components/bots/kit/status';
import { Button } from '../../components/ui/Button';
import { useStoreDispatch } from '../../hooks/useStore';
import {
  confirmAutomationProposal,
  showAutomationError,
  useAutomationSnapshot,
} from '../automations/client';
import { formatNextRun, formatSchedule, workspaceLabel } from '../automations/schedule';
import type { AutomationDraft } from '../automations/types';
import { TeammateFace } from './TeammateFace';

/** An automation an agent proposes for a teammate, to add with one click, and how it stands since. */
export function AutomationOffer({
  teammate,
  draft: { title, prompt, schedule, timezone, workspaceCwd },
  proposal,
  error,
}: {
  /** None once it was removed. */
  teammate: Teammate | undefined;
  draft: AutomationDraft;
  /** None until the sidecar has it. */
  proposal: AutomationProposal | undefined;
  error: string | null;
}) {
  const dispatch = useStoreDispatch();
  const { automations } = useAutomationSnapshot();
  const [adding, setAdding] = useState(false);
  const add = async () => {
    if (!proposal) return;
    setAdding(true);
    try {
      await confirmAutomationProposal(proposal.id);
    } catch (failure) {
      showAutomationError(failure);
    }
    setAdding(false);
  };
  const when = formatSchedule(schedule, timezone);
  let foot = (
    <Button
      variant="primary"
      loading={adding}
      disabled={!proposal || adding}
      onClick={() => void add()}
    >
      Add automation
    </Button>
  );
  if (error) foot = <p className="text-pretty text-body text-danger">{error}</p>;
  else if (!teammate || proposal?.status === 'confirmed') {
    const { status, words } = standing(
      automations.find(({ id }) => teammate && id === proposal?.automationId),
    );
    const line = (
      <>
        <StatusIcon status={status} />
        {words}
      </>
    );
    foot = teammate ? (
      <button
        type="button"
        onClick={() => {
          dispatch({ type: 'OPEN_TEAMMATES', teammateId: teammate.id });
        }}
        className="flex items-center gap-2 rounded-md text-body text-secondary transition-colors duration-quick ease-out hover:text-primary"
      >
        {line}
        <OpensMark />
      </button>
    ) : (
      <p className="flex items-center gap-2 text-body text-secondary">{line}</p>
    );
  }
  return (
    <div className="w-full max-w-chat-card">
      <BotCard label={`Automation: ${title}`}>
        <div className="flex gap-3 px-5 py-1.5">
          {teammate && <TeammateFace look={teammate.look} size={28} />}
          <div className="min-w-0 flex-1">
            <h3 className="truncate text-body-strong text-primary">{title}</h3>
            <p className="text-body text-secondary">
              {workspaceCwd ? `${when} · ${workspaceLabel(workspaceCwd)}` : when}
            </p>
            {prompt.trim() !== title && (
              <p className="mt-2 line-clamp-3 text-pretty text-body text-muted">{prompt}</p>
            )}
            <div className="mt-3 flex min-h-control-md items-center">{foot}</div>
          </div>
        </div>
      </BotCard>
    </div>
  );
}

function standing(automation: Automation | undefined): { status: BotStatus; words: string } {
  if (!automation) return { status: 'stopped', words: 'Removed' };
  const { enabled, nextRunAt, completedAt, timezone } = automation;
  if (!enabled && completedAt === null) return { status: 'paused', words: 'Paused' };
  return {
    status: enabled ? 'waiting' : 'done',
    words: formatNextRun(nextRunAt, completedAt, timezone),
  };
}
