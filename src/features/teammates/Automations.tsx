import { useRef, useState, type ComponentType, type ReactNode, type Ref } from 'react';
import { flushSync } from 'react-dom';
import { Check, CirclePause, Ellipsis, GitPullRequest, Play, Plus, Trash } from '@droidex/icons';
import {
  automationTeammateId,
  type Automation,
  type AutomationRun,
  type AutomationSchedule,
  type Teammate,
} from '@droidex/protocol';
import { comingTime } from '../../components/bots/chat/chatTime';
import { ClockFace, TimedFace } from '../../components/bots/chat/ReminderFace';
import { SettingsGroup } from '../../components/bots/chat/SettingsGroup';
import { useBotEscape } from '../../components/bots/chat/useBotEscape';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { Menu } from '../../components/ui/Menu';
import { Row } from '../../components/ui/Row';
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
  formatNextRun,
  formatSchedule,
  isAutomationRunActive,
  latestRunsByAutomation,
  minutesBetween,
} from '../automations/schedule';
import { AutomationDialog } from './AutomationDialog';
import { changeTeammate } from './client';

/** What a teammate does by itself, at a set time or on a pull request. */
export function Automations({ teammate }: { teammate: Teammate }) {
  const { id, onPullRequest } = teammate;
  const [editing, setEditing] = useState<{ automation?: Automation } | null>(null);
  const { automations, runs } = useAutomationSnapshot();
  const its = automations.filter(({ target }) => automationTeammateId(target) === id);
  const latest = latestRunsByAutomation(runs);
  return (
    <SettingsGroup title="Automations">
      <ul className="flex flex-col gap-2 py-1 empty:hidden">
        {onPullRequest && (
          <TimedCard
            title="New pull requests"
            face={
              <TimedFace
                mark={<RoundMark icon={GitPullRequest} />}
                title="New pull requests"
                when="Its usual work"
              />
            }
          >
            <Menu.Item
              icon={CirclePause}
              onSelect={() => void changeTeammate({ ...teammate, onPullRequest: undefined })}
            >
              Turn off
            </Menu.Item>
          </TimedCard>
        )}
        {its.map((automation) => (
          <AutomationRow
            key={automation.id}
            automation={automation}
            run={latest.get(automation.id)}
            onEdit={() => {
              setEditing({ automation });
            }}
          />
        ))}
      </ul>
      <Row
        icon={<Plus />}
        label="New automation"
        aria-haspopup="dialog"
        onClick={() => {
          setEditing({});
        }}
      />
      {editing && (
        <AutomationDialog
          teammate={teammate}
          automation={editing.automation}
          onClose={() => {
            setEditing(null);
          }}
        />
      )}
    </SettingsGroup>
  );
}

function AutomationRow({
  automation,
  run,
  onEdit,
}: {
  automation: Automation;
  run: AutomationRun | undefined;
  onEdit: () => void;
}) {
  const { id, title, enabled } = automation;
  const row = useRef<HTMLLIElement>(null);
  const [asking, setAsking] = useState(false);
  // A run is closed a little after its chat has answered.
  const answered = useStoreSelector(({ sessions }) => {
    const chat = run?.appSessionId ? sessions[run.appSessionId] : undefined;
    return chat !== undefined && !sessionIsLive(chat);
  });
  const active = isAutomationRunActive(run);
  const keep = () => {
    flushSync(() => {
      setAsking(false);
    });
    row.current?.querySelector<HTMLElement>('[aria-haspopup]')?.focus();
  };
  useBotEscape(keep, asking);
  if (asking)
    return (
      <Card as="li" className="flex min-h-16 items-center gap-2 p-3">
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
      </Card>
    );
  return (
    <TimedCard
      ref={row}
      title={title}
      face={<AutomationFace automation={automation} active={active && !answered} />}
      onOpen={onEdit}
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
        {enabled ? 'Pause' : 'Resume'}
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
    </TimedCard>
  );
}

/** What happens by itself, as Bot's reminders stand in its panel. */
function TimedCard({
  ref,
  title,
  face,
  onOpen,
  children,
}: {
  ref?: Ref<HTMLLIElement>;
  title: string;
  face: ReactNode;
  /** Left out, the card opens its menu. */
  onOpen?: () => void;
  /** What its menu offers. */
  children: ReactNode;
}) {
  const button = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const toggle = () => {
    setOpen(!open);
  };
  return (
    <li ref={ref}>
      <Card className="flex items-center pr-2 transition-colors duration-quick hover:bg-raised-hover">
        <button
          type="button"
          onClick={onOpen ?? toggle}
          className="flex min-w-0 flex-1 items-center gap-3 rounded-lg p-3 text-left focus-visible:-outline-offset-2"
        >
          {face}
        </button>
        <Button
          ref={button}
          variant="ghost"
          size="sm"
          icon={Ellipsis}
          aria-label={`More for ${title}`}
          aria-haspopup="menu"
          aria-expanded={open}
          onClick={toggle}
        />
        <Menu
          open={open}
          onClose={() => {
            setOpen(false);
          }}
          anchorRef={button}
          label={`More for ${title}`}
          width={180}
        >
          {children}
        </Menu>
      </Card>
    </li>
  );
}

/** Stands where the clock does when there is no time to show. */
function RoundMark({ icon: Icon }: { icon: ComponentType<{ className?: string }> }) {
  return (
    <span className="flex shrink-0 rounded-full bg-elevated p-3 text-secondary" aria-hidden="true">
      <Icon className="size-icon-md" />
    </span>
  );
}

function AutomationFace({
  automation: { title, enabled, schedule, timezone, nextRunAt, completedAt, lastRunStatus },
  active,
}: {
  automation: Automation;
  active: boolean;
}) {
  const paused = !enabled && completedAt === null;
  let when: ReactNode =
    nextRunAt === null ? formatNextRun(null, completedAt, timezone) : comingTime(nextRunAt);
  if (active) when = 'Working…';
  else if (lastRunStatus === 'failed') when = <span className="text-danger">Didn’t finish</span>;
  else if (paused) when = 'Paused';
  // No clock tells its time then.
  if (paused)
    when = (
      <>
        {when} · {formatSchedule(schedule, timezone)}
      </>
    );
  return (
    <TimedFace
      mark={
        nextRunAt === null ? (
          <RoundMark icon={completedAt === null ? CirclePause : Check} />
        ) : (
          <ClockFace at={nextRunAt} />
        )
      }
      title={title}
      when={when}
      repeat={paused ? undefined : rhythmOf(schedule)}
    />
  );
}

function rhythmOf(schedule: AutomationSchedule) {
  if (schedule.kind === 'once') return undefined;
  if (schedule.kind === 'cron') return minutesBetween(schedule) ?? 'custom';
  return schedule.kind;
}
