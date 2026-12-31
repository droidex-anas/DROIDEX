import { useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { CirclePause, Ellipsis, Play, Plus, Trash } from '@droidex/icons';
import {
  automationTeammateId,
  type Automation,
  type AutomationRun,
  type Teammate,
} from '@droidex/protocol';
import { useBotEscape } from '../../components/bots/chat/useBotEscape';
import { WorkRow } from '../../components/bots/chat/WorkRow';
import { StatusIcon, type BotStatus } from '../../components/bots/kit/status';
import { Button } from '../../components/ui/Button';
import { Menu } from '../../components/ui/Menu';
import { Tooltip } from '../../components/ui/Tooltip';
import { useStoreSelector } from '../../hooks/useStore';
import { sessionIsLive } from '../../lib/sessions';
import {
  deleteAutomation,
  runAutomationNow,
  setAutomationEnabled,
  showAutomationError,
  useAutomationSnapshot,
} from '../automations/client';
import {
  editAutomationState,
  formatNextRun,
  formatSchedule,
  isAutomationRunActive,
  latestRunsByAutomation,
  newRoutine,
} from '../automations/schedule';
import type { AutomationEditorState } from '../automations/types';
import { PanelSection, PanelText } from '../projects/PanelSection';

/** What a teammate does by itself on a schedule. Each run is one of its jobs. */
export function Routines({
  teammate: { id, name },
  onEdit,
}: {
  teammate: Teammate;
  onEdit: (editor: AutomationEditorState) => void;
}) {
  const { automations, runs, scheduler } = useAutomationSnapshot();
  const routines = automations.filter(({ target }) => automationTeammateId(target) === id);
  const latest = latestRunsByAutomation(runs);
  return (
    <PanelSection
      title="Routines"
      action={
        <Tooltip label="New routine">
          <Button
            variant="ghost"
            size="sm"
            icon={Plus}
            aria-label="New routine"
            onClick={() => {
              onEdit(newRoutine(id));
            }}
          />
        </Tooltip>
      }
    >
      {routines.length === 0 && scheduler.ready && (
        <PanelText muted>{`Tell ${name} what to do every morning, or press +.`}</PanelText>
      )}
      <ul>
        {routines.map((routine) => (
          <Routine
            key={routine.id}
            routine={routine}
            run={latest.get(routine.id)}
            onEdit={() => {
              onEdit(editAutomationState(routine, { modelId: null, reasoningEffort: null }));
            }}
          />
        ))}
      </ul>
    </PanelSection>
  );
}

function Routine({
  routine,
  run,
  onEdit,
}: {
  routine: Automation;
  run: AutomationRun | undefined;
  onEdit: () => void;
}) {
  const { id, title, enabled } = routine;
  const menu = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [asking, setAsking] = useState(false);
  // A run is closed a little after its chat has answered.
  const answered = useStoreSelector(({ sessions }) => {
    const chat = run?.appSessionId ? sessions[run.appSessionId] : undefined;
    return chat !== undefined && !sessionIsLive(chat);
  });
  const active = isAutomationRunActive(run);
  const { status, words } = standing(routine, active && !answered);
  const keep = () => {
    flushSync(() => {
      setAsking(false);
    });
    menu.current?.focus();
  };
  useBotEscape(keep, asking);
  if (asking)
    return (
      <li className="flex items-center gap-2 rounded-lg bg-elevated px-3 py-2.5">
        <span className="min-w-0 flex-1">
          <span className="block truncate text-body-strong text-primary">Delete “{title}”?</span>
          <span className="mt-0.5 block truncate text-body text-muted">Its past work stays.</span>
        </span>
        <Button autoFocus variant="ghost" size="sm" onClick={keep}>
          Cancel
        </Button>
        <Button
          variant="danger"
          size="sm"
          onClick={() => {
            setAsking(false);
            deleteAutomation(id).catch(showAutomationError);
          }}
        >
          Delete
        </Button>
      </li>
    );
  return (
    <li className="group flex items-start rounded-lg pr-2 transition-colors duration-quick ease-out hover:bg-elevated">
      <div className="min-w-0 flex-1">
        <WorkRow
          mark={<StatusIcon status={status} />}
          title={title}
          words={words}
          asks={status === 'failed'}
          onOpen={onEdit}
        />
      </div>
      <Button
        ref={menu}
        variant="ghost"
        size="sm"
        icon={Ellipsis}
        aria-label={`More for ${title}`}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => {
          setOpen(!open);
        }}
        className="mt-1.5 transition-opacity duration-quick focus-visible:opacity-100 aria-expanded:opacity-100 group-hover:opacity-100 can-hover:opacity-0"
      />
      <Menu
        open={open}
        onClose={() => {
          setOpen(false);
        }}
        anchorRef={menu}
        label={`More for ${title}`}
        width={180}
      >
        <Menu.Item
          icon={Play}
          disabled={active}
          onSelect={() => {
            runAutomationNow(id).catch(showAutomationError);
          }}
        >
          Run now
        </Menu.Item>
        <Menu.Item
          icon={enabled ? CirclePause : Play}
          onSelect={() => {
            setAutomationEnabled(id, !enabled).catch(showAutomationError);
          }}
        >
          {enabled ? 'Pause' : 'Turn on'}
        </Menu.Item>
        <Menu.Divider />
        <Menu.Item
          icon={Trash}
          danger
          onSelect={() => {
            setAsking(true);
          }}
        >
          Delete…
        </Menu.Item>
      </Menu>
    </li>
  );
}

function standing(
  { enabled, schedule, timezone, completedAt, lastRunStatus, lastRunError }: Automation,
  active: boolean,
): { status: BotStatus; words: string } {
  const when = formatSchedule(schedule, timezone);
  if (active) return { status: 'running', words: when };
  if (lastRunStatus === 'failed') return { status: 'failed', words: lastRunError ?? when };
  if (enabled) return { status: 'waiting', words: when };
  if (completedAt !== null)
    return { status: 'done', words: formatNextRun(null, completedAt, timezone) };
  return { status: 'paused', words: `Paused · ${when}` };
}
