import { Fragment, useRef, useState, type ReactElement } from 'react';
import {
  HARNESSES,
  type BotActivityDetail,
  type BotActivityRow,
  type BotSnapshot,
} from '@droidex/protocol';
import { ChevronDown } from '@droidex/icons';
import { bot } from '../../../features/bot/bot';
import { AUTONOMY_LABELS, AUTONOMY_LEVELS } from '../../../lib/autonomy';
import { BypassConfirmDialog } from '../../AutonomySelector';
import { shortModelName } from '../../ModelIcon';
import { Button } from '../../ui/Button';
import { Menu } from '../../ui/Menu';
import { homeOf } from '../accounts';
import { modelNameOf } from '../botView';
import { effortName } from '../kit/BotCard';
import { attempt } from './act';
import { ModelMark } from './HomeControls';
import { isOver } from './jobs';

type Child = BotActivityDetail['children'][number];
type Changes = Parameters<typeof bot.updateChatSettings>[0]['changes'];

/** As the bot's backend lets each through (allowBotStep in sidecar/src/bot/childSteps.ts). */
const ALLOWS: Record<Child['autonomy'], string> = {
  off: 'Asks before commands and file changes.',
  low: 'Edits its own folder. Asks before anything else.',
  medium:
    'Edits its own folder and runs any command. Asks before it edits or deletes elsewhere, or merges into main.',
  high: 'Edits outside its folder too. Asks before it merges into main.',
  bypass: 'Runs without asking, except to merge into main.',
};

const TAKES_CHANGES = new Set<Child['state']>(['running', 'waiting', 'idle']);

/** Whether an agent's model and the rest are yours to change: not while it, its job or the bot stands still. */
export const canChange = (child: Child, job: BotActivityRow, { paused }: BotSnapshot) =>
  TAKES_CHANGES.has(child.state) && !paused && job.status !== 'paused' && !isOver(job);

/** What an agent runs on and how much it does without asking, each a press away from something else. */
export function AgentSettings({ child, snapshot }: { child: Child; snapshot: BotSnapshot }) {
  const { chat, epoch, login, role, pending } = child;
  const { modelId, reasoningEffort, autonomy } = pending ?? child;
  const [refused, setRefused] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [confirmBypassOpen, setConfirmBypassOpen] = useState(false);
  /** The next change names the last one, which can be ahead of what is shown. */
  const revision = useRef(0);
  const { models, model, efforts, effort } = homeOf(snapshot.customize, {
    login,
    modelId,
    reasoningEffort,
  });

  const change = async (changes: Changes) => {
    setRefused(null);
    setSaving(true);
    const expectedRevision = Math.max(revision.current, child.settingsRevision);
    const done = await attempt(bot.updateChatSettings({ expectedRevision, chat, epoch, changes }));
    setSaving(false);
    if (!done) return;
    revision.current = done.settingsRevision;
    for (const field of Object.values(done.fields))
      if (field.state === 'rejected') setRefused(field.reason);
  };

  const note = refused ?? (pending ? 'It changes with its next message.' : null);
  return (
    <div className="px-5 pb-3 pt-1">
      <div role="group" aria-label="Runs on" className="flex flex-wrap items-center gap-2">
        <Choice
          label="Model"
          icon={<ModelMark model={model} provider={login.provider} />}
          value={modelId}
          shown={modelNameOf(snapshot, login, modelId)}
          options={models.map((one) => ({
            value: one.id,
            label: shortModelName(one.displayName),
            icon: <ModelMark model={one} provider={login.provider} />,
          }))}
          busy={saving}
          onPick={(id) => {
            void change({ modelId: id });
          }}
        />
        {effort && efforts.length > 0 && (
          <Choice
            label="Effort"
            value={effort}
            shown={effortName(effort)}
            options={efforts.map((one) => ({
              value: one,
              label: effortName(one),
            }))}
            busy={saving}
            onPick={(next) => {
              void change({ reasoningEffort: next });
            }}
          />
        )}
        {/* One that only reads has nothing to ask about. */}
        {role === 'writer' && (
          <Choice
            label="Permissions"
            value={autonomy}
            shown={AUTONOMY_LABELS[autonomy]}
            options={AUTONOMY_LEVELS.filter(
              (level) => level !== 'off' || HARNESSES[login.provider].autonomy.asksBeforeEdits,
            ).map((level) => ({
              value: level,
              label: AUTONOMY_LABELS[level],
              detail: ALLOWS[level],
              danger: level === 'bypass',
            }))}
            busy={saving}
            onPick={(next) => {
              if (next === 'bypass' && autonomy !== 'bypass') {
                setConfirmBypassOpen(true);
                return;
              }
              void change({ autonomy: next });
            }}
          />
        )}
      </div>
      <p
        role="status"
        className={`text-caption ${note ? 'pt-2' : ''} ${refused ? 'text-danger' : 'text-muted'}`}
      >
        {note}
      </p>
      {confirmBypassOpen && !saving && (
        <BypassConfirmDialog
          scope="bot"
          onCancel={() => {
            setConfirmBypassOpen(false);
          }}
          onConfirm={() => {
            setConfirmBypassOpen(false);
            void change({ autonomy: 'bypass' });
          }}
        />
      )}
    </div>
  );
}

function Choice<Value extends string>({
  label,
  icon,
  value,
  shown,
  options,
  busy,
  onPick,
}: {
  label: string;
  icon?: ReactElement;
  value: Value;
  /** The value in words. */
  shown: string;
  options: {
    value: Value;
    label: string;
    detail?: string;
    icon?: ReactElement;
    danger?: boolean;
  }[];
  busy: boolean;
  onPick: (value: Value) => void;
}) {
  const anchor = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const selectedDanger = options.some((option) => option.value === value && option.danger);
  return (
    <>
      <Button
        ref={anchor}
        size="sm"
        shape="round"
        icon={icon}
        aria-label={`${label}: ${shown}`}
        aria-haspopup="menu"
        aria-expanded={open}
        disabled={options.length < 2}
        // Not disabled meanwhile, or the closing menu could not give it back the focus.
        aria-busy={busy}
        labelClassName="flex min-w-0 items-center gap-1"
        onClick={() => {
          setOpen((was) => !was);
        }}
      >
        <span className={`max-w-40 truncate ${selectedDanger ? 'text-danger' : ''}`}>{shown}</span>
        <ChevronDown className="size-icon-sm shrink-0 text-muted" aria-hidden="true" />
      </Button>
      <Menu
        open={open}
        onClose={() => {
          setOpen(false);
        }}
        anchorRef={anchor}
        label={label}
        width={options.some(({ detail }) => detail) ? 320 : 220}
        className="max-h-80"
      >
        {options.map((option) => (
          <Fragment key={option.value}>
            {option.danger && <Menu.Divider />}
            <Menu.Item
              danger={option.danger}
              checked={option.value === value}
              onSelect={() => {
                if (!busy && option.value !== value) onPick(option.value);
              }}
            >
              {option.icon}
              <span className="min-w-0 flex-1">
                {option.label}
                {option.detail && <Menu.Description>{option.detail}</Menu.Description>}
              </span>
            </Menu.Item>
          </Fragment>
        ))}
      </Menu>
    </>
  );
}
