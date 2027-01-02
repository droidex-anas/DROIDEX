import { useRef, useState } from 'react';
import type { Automation, AutomationSchedule, Teammate } from '@droidex/protocol';
import { Button } from '../../components/ui/Button';
import { Dialog, DialogActions, DialogBody, DialogTitle } from '../../components/ui/Dialog';
import { SegmentedControl, type Segment } from '../../components/ui/SegmentedControl';
import { useStoreSelector } from '../../hooks/useStore';
import { createAutomation, updateAutomation } from '../automations/client';
import {
  defaultAutomationDraft,
  minutesBetween,
  validateAutomationDraft,
  workspaceLabel,
} from '../automations/schedule';
import {
  EditorRow,
  ScheduleControls,
  scheduleForKind,
  useInvalidScheduleInput,
} from '../automations/ScheduleControls';
import { SelectMenu } from '../automations/SelectMenu';
import { saveTeammate } from './client';
import { TeammateFace } from './TeammateFace';

type Repeat = AutomationSchedule['kind'] | 'minutes' | 'pull-request';

const REPEATS: readonly Segment<Repeat>[] = [
  { value: 'hourly', label: 'Hourly' },
  { value: 'daily', label: 'Daily' },
  { value: 'weekdays', label: 'Weekdays' },
  { value: 'weekly', label: 'Weekly' },
  { value: 'once', label: 'Once' },
];
/** Only for one that already runs that way, as an agent can write it. */
const MINUTES_REPEAT: Segment<Repeat> = { value: 'minutes', label: 'Minutes' };
const CUSTOM: Segment<Repeat> = { value: 'cron', label: 'Custom' };
/** It belongs to the teammate, not to an automation. */
const PULL_REQUEST: Segment<Repeat> = { value: 'pull-request', label: 'Pull request' };
const MINUTES = [5, 10, 15, 20, 30];

const everyMinutes = (minutes: number): AutomationSchedule => ({
  kind: 'cron',
  expression: `*/${String(minutes)} * * * *`,
});

/** What it is called in a list: the first thing it is told to do, as long as the sidecar keeps it. */
const titleOf = (prompt: string) =>
  ((/^.*?(?=[.!?](?:\s|$)|\n|$)/.exec(prompt.trim())?.[0] ?? '').trim() || prompt.trim())
    .slice(0, 120)
    .trim();

/** What a teammate does by itself, and when. */
export function AutomationDialog({
  teammate,
  automation,
  onClose,
}: {
  teammate: Teammate;
  /** Left out, it makes a new one. */
  automation?: Automation | undefined;
  onClose: () => void;
}) {
  const { id, name, look, onPullRequest } = teammate;
  const [start] = useState(
    () =>
      automation ?? {
        ...defaultAutomationDraft(null),
        target: { kind: 'new-session' as const, teammateId: id },
        schedule: { kind: 'daily' as const, time: '09:00' },
      },
  );
  const { timezone } = start;
  const [draft, setDraft] =
    useState<Pick<Automation, 'prompt' | 'schedule' | 'workspaceCwd'>>(start);
  const { prompt, schedule, workspaceCwd } = draft;
  const [onPulls, setOnPulls] = useState(false);
  const [invalidInput, setInvalidInput] = useInvalidScheduleInput(schedule, timezone);
  const folders = useStoreSelector((state) => state.workspaceCwds);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  const words = useRef<HTMLTextAreaElement>(null);
  const change = (part: Partial<typeof draft>) => {
    setDraft((current) => ({ ...current, ...part }));
    setError(undefined);
  };
  const minutes = minutesBetween(schedule);
  const kind = minutes ? 'minutes' : schedule.kind;
  const repeat: Repeat = onPulls ? 'pull-request' : kind;
  const repeats = [
    ...(minutesBetween(start.schedule) ? [MINUTES_REPEAT] : []),
    ...REPEATS,
    ...(kind === 'cron' ? [CUSTOM] : []),
    ...(automation || onPullRequest ? [] : [PULL_REQUEST]),
  ];

  const saveAutomation = () => {
    const changes = {
      prompt: prompt.trim(),
      // A name of its own stays.
      title:
        automation && automation.title !== titleOf(automation.prompt)
          ? automation.title
          : titleOf(prompt),
      workspaceCwd,
      ...(schedule !== start.schedule && {
        schedule,
        // One that ran its last time runs again at the new one.
        enabled: start.enabled || automation?.completedAt !== null,
      }),
    };
    const problem = validateAutomationDraft({ ...start, ...changes }, []);
    if (problem) throw new Error(problem);
    return automation
      ? updateAutomation(automation.id, changes)
      : createAutomation({ ...start, ...changes });
  };
  const save = async () => {
    setSaving(true);
    try {
      await (onPulls ? saveTeammate({ ...teammate, onPullRequest: true }) : saveAutomation());
      onClose();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
      setSaving(false);
    }
  };

  return (
    <Dialog
      size="form"
      onClose={onClose}
      dismissible={!saving}
      aria-busy={saving}
      initialFocusRef={words}
    >
      <div className="flex items-center gap-3">
        <TeammateFace look={look} size={44} />
        <DialogTitle className="min-w-0 truncate">What should {name} do?</DialogTitle>
      </div>
      <DialogBody className="bot-form mt-3 flex flex-col gap-6">
        <textarea
          ref={words}
          value={onPulls ? 'Its usual work.' : prompt}
          readOnly={onPulls}
          rows={5}
          aria-label={`What should ${name} do?`}
          placeholder="Look at what came in since last time and tell me what matters."
          onChange={(event) => {
            change({ prompt: event.target.value });
          }}
          className={`w-full shrink-0 resize-none rounded-md bg-field px-3 py-2 text-body placeholder:text-muted transition-colors duration-quick focus-visible:bg-active focus-visible:outline-none ${onPulls ? 'text-muted' : 'text-primary'}`}
        />
        <div className="flex flex-col gap-2">
          <p className="text-label text-secondary">When</p>
          <SegmentedControl
            label="When"
            size="md"
            fill
            options={repeats}
            value={repeat}
            onChange={(next) => {
              setInvalidInput(null);
              setOnPulls(next === 'pull-request');
              if (next === 'pull-request' || next === kind) return;
              change({
                schedule: next === 'minutes' ? everyMinutes(30) : scheduleForKind(next, schedule),
              });
            }}
          />
          <div className="rounded-lg bg-elevated/50">
            {onPulls ? (
              <>
                <EditorRow label="On">Each pull request one of your chats opens</EditorRow>
                <EditorRow label="Folder">The chat’s own</EditorRow>
              </>
            ) : (
              <>
                {/* On one line, so the folder below stays put whatever it asks for. */}
                <div className="flex flex-wrap">
                  {minutes ? (
                    <EditorRow label="Every">
                      <SelectMenu
                        value={String(minutes)}
                        ariaLabel="Every"
                        width={200}
                        onChange={(next) => {
                          change({ schedule: everyMinutes(Number(next)) });
                        }}
                        options={[...new Set([...MINUTES, minutes])]
                          .sort((one, other) => one - other)
                          .map((every) => ({
                            value: String(every),
                            label: `${String(every)} minutes`,
                          }))}
                      />
                    </EditorRow>
                  ) : (
                    <ScheduleControls
                      schedule={schedule}
                      timezone={timezone}
                      invalidInput={invalidInput}
                      onInvalidInputChange={setInvalidInput}
                      onChange={(next) => {
                        change({ schedule: next });
                      }}
                    />
                  )}
                </div>
                <EditorRow label="Folder">
                  <SelectMenu
                    value={workspaceCwd ?? ''}
                    ariaLabel="Folder"
                    searchable
                    width={320}
                    placeholder={workspaceLabel(workspaceCwd)}
                    onChange={(next) => {
                      change({ workspaceCwd: next || null });
                    }}
                    options={[
                      { value: '', label: 'None' },
                      ...folders.map((cwd) => ({
                        value: cwd,
                        label: workspaceLabel(cwd),
                        detail: cwd,
                      })),
                    ]}
                  />
                </EditorRow>
              </>
            )}
          </div>
        </div>
      </DialogBody>
      <DialogActions>
        {error && (
          <p role="alert" className="mr-auto line-clamp-2 min-w-0 text-body text-danger">
            {error}
          </p>
        )}
        <Button variant="ghost" disabled={saving} onClick={onClose}>
          Cancel
        </Button>
        <Button
          variant="primary"
          loading={saving}
          disabled={
            saving ||
            (!onPulls && (prompt.trim() === '' || invalidInput !== null || draft === start))
          }
          onClick={() => void save()}
        >
          Save
        </Button>
      </DialogActions>
    </Dialog>
  );
}
