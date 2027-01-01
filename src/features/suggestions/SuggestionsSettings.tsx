import { useEffect, useRef, useState } from 'react';
import { SMALL_MODEL_PROVIDERS, type LastGuess } from '@droidex/protocol';
import { ChevronDown } from '@droidex/icons';
import { SettingRow } from '../../components/settingsKit';
import { Switch } from '../../components/Switch';
import { formatTurnBreakTime } from '../../components/transcript/messageTime';
import { Badge } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { Collapse, FoldChevron } from '../../components/ui/Collapse';
import { Menu } from '../../components/ui/Menu';
import { PageHeader } from '../../components/ui/Page';
import { SectionHeader } from '../../components/ui/SectionHeader';
import { SegmentedControl } from '../../components/ui/SegmentedControl';
import { useEscapeLayer } from '../../components/ui/useEscapeLayer';
import { shallowEqual, useStoreSelector } from '../../hooks/useStore';
import {
  clearHabits,
  clearSuggestedTasks,
  configureSuggestions,
  leaveOutRepository,
  listHabits,
  listHiddenTasks,
  removeHabit,
  restoreSuggestedTask,
} from '../../lib/commands';
import { pathWithin, uniqueRepositoryWorkspaceCwds, workspaceName } from '../../lib/workspaces';
import { SuggestionModelPicker } from './SuggestionModelPicker';

const TASK_SEARCH_OPTIONS = [
  { value: 'off', label: 'Off' },
  { value: 'daily', label: 'Daily' },
  { value: 'weekly', label: 'Weekly' },
] as const;

export function SuggestionsSettings() {
  const settings = useStoreSelector((state) => state.suggestionSettings);
  const lacksAutomatic = useStoreSelector(({ providerStatuses }) =>
    // One that has not reported yet may still be ready.
    SMALL_MODEL_PROVIDERS.every((able) =>
      providerStatuses.some(
        ({ provider, readiness }) => provider === able && readiness !== 'ready',
      ),
    ),
  );
  const predicts = settings !== null && (settings.predictions || settings.botPredictions);
  const reads = settings?.tasks && settings.taskSearch !== 'off';
  return (
    <>
      <PageHeader
        title={
          <>
            Suggestions <Badge>Beta</Badge>
          </>
        }
        description="They only fill the composer. Nothing is sent until you send it."
      />
      <Card className="mb-8">
        <SettingRow
          label="Prompt predictions"
          description="After a reply, the empty composer shows what you might send next. Press Tab to use it. Each one is a small request on your plan."
        >
          <Switch
            label="Prompt predictions"
            checked={settings?.predictions ?? false}
            disabled={!settings}
            onChange={(predictions) => {
              configureSuggestions({ predictions });
            }}
          />
        </SettingRow>
        <SettingRow
          label="Predictions in Bot’s chat"
          description="Two or three answers over the field to send with a press, made from what Bot said last and how its latest jobs stand. Each time is a small request on your plan."
        >
          <Switch
            label="Predictions in Bot’s chat"
            checked={settings?.botPredictions ?? false}
            disabled={!settings}
            onChange={(botPredictions) => {
              configureSuggestions({ botPredictions });
            }}
          />
        </SettingRow>
        <SettingRow
          label="Prediction model"
          description={
            <>
              It is sent the last few prompts and replies, and stays quiet when only you know what
              comes next. Automatic is Haiku in Claude Code chats and Luna in Codex chats. Every
              other chat goes to whichever of the two you are signed in to, so to Anthropic or
              OpenAI. High reasoning makes a guess slower.
              {predicts &&
                (lacksAutomatic && !settings.predictionModel ? <NoAutomatic /> : <LastGuessLine />)}
            </>
          }
        >
          <SuggestionModelPicker
            label="Prediction model"
            chosen={settings?.predictionModel ?? null}
            disabled={!predicts}
            onChoose={(predictionModel) => {
              configureSuggestions({ predictionModel });
            }}
          />
        </SettingRow>
        <SettingRow
          label="Learn your habits"
          description="At most once a day, the prediction model reads what you typed after recent replies and writes down what you tend to ask for and how you write. The lines stay on this Mac and go along with each guess to the prediction model."
        >
          <Switch
            label="Learn your habits"
            checked={settings?.learnHabits ?? false}
            disabled={!predicts}
            onChange={(learnHabits) => {
              configureSuggestions({ learnHabits });
            }}
          />
        </SettingRow>
        {predicts && settings.learnHabits && <LearnedHabits />}
        <SettingRow
          label="Suggested tasks"
          description="A new chat shows work earlier chats left open in that repository. Agents write it up as they find it, which adds a little to their replies. Bot’s panel shows what Bot could take on: failing checks, waiting pull requests, security alerts and failed automations. Applies to agents started after you change it."
        >
          <Switch
            label="Suggested tasks"
            checked={settings?.tasks ?? false}
            disabled={!settings}
            onChange={(tasks) => {
              configureSuggestions({ tasks });
            }}
          />
        </SettingRow>
        <SettingRow
          label="Find forgotten ideas"
          description="A model reads what you typed since last time and writes a prompt for things you mentioned and never went back to. In each repository a pass uses about 300 tokens for every prompt you typed, and up to 9,000 to write ideas up, or more with high reasoning. The first one goes back two weeks."
        >
          <SegmentedControl
            size="md"
            label="Find forgotten ideas"
            value={settings?.taskSearch ?? 'off'}
            options={TASK_SEARCH_OPTIONS}
            disabled={!settings?.tasks}
            onChange={(taskSearch) => {
              configureSuggestions({ taskSearch });
            }}
          />
        </SettingRow>
        <SettingRow
          label="Reading model"
          description={
            <>
              It is sent what you typed and the replies around it, and matching file names, lines of
              code, commits and pull request titles. It gets no tools. Automatic is Haiku, or Luna
              without a Claude Code sign-in.
              {reads && lacksAutomatic && !settings.taskSearchModel && <NoAutomatic />}
            </>
          }
        >
          <SuggestionModelPicker
            label="Reading model"
            chosen={settings?.taskSearchModel ?? null}
            disabled={!reads}
            // Haiku was still thinking after 17 minutes, and a reading is given up after 20.
            leftOutEffort="max"
            onChoose={(taskSearchModel) => {
              configureSuggestions({ taskSearchModel });
            }}
          />
        </SettingRow>
        <SettingRow
          label="Suggest teammates"
          description="At most once a week, Bot checks recent chat titles and offers a teammate when the same kind of work keeps coming back."
        >
          <Switch
            label="Suggest teammates"
            checked={settings?.suggestTeammates ?? false}
            disabled={!settings}
            onChange={(suggestTeammates) => {
              configureSuggestions({ suggestTeammates });
            }}
          />
        </SettingRow>
      </Card>
      <SectionHeader title="Your chats" />
      <Card className="mb-8">
        <SkippedRepositories />
        <HiddenTasks />
        <SettingRow
          label="Clear suggestion data"
          description="Forgets the tasks agents wrote, what was found, what you hid and the habits learned. Your chats stay."
        >
          <ClearButton disabled={!settings} />
        </SettingRow>
      </Card>
    </>
  );
}

function NoAutomatic() {
  return (
    <span className="mt-1 block">
      Automatic needs Claude Code or Codex, and neither is ready. Pick a model instead.
    </span>
  );
}

const GUESS_ENDS: Record<LastGuess['outcome'], string> = {
  shown: 'Shown in the chat',
  nothing: 'Nothing to suggest',
  tooLong: 'The answer was too long to show',
  late: 'No answer within 30 seconds',
  dropped: 'Dropped before it was ready',
  failed: 'Failed',
};

/** Tells a guess that had nothing to say from one that broke, which look the same in a chat. */
function LastGuessLine() {
  const last = useStoreSelector((state) => state.lastGuess);
  let line = 'No guess since DROIDEX started.';
  if (last) {
    const end = GUESS_ENDS[last.outcome] + (last.reason ? `: ${last.reason}` : '');
    line = `Last guess: ${formatTurnBreakTime(last.askedAt, Date.now())}. ${end}.`;
  }
  return <span className="mt-1 block">{line}</span>;
}

function LearnedHabits() {
  const habits = useStoreSelector((state) => state.habits);
  const isConnected = useStoreSelector((state) => state.connection === 'connected');
  const [isOpen, setIsOpen] = useState(false);
  const foldRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (isConnected) listHabits();
  }, [isConnected]);
  // The row pressed goes away, and with the last one the list's own button does too.
  const change = (send: () => void, left: number) => () => {
    send();
    (left > 0 ? foldRef : listRef).current?.focus();
  };
  return (
    <div ref={listRef} tabIndex={-1}>
      {habits.length === 0 ? (
        <SettingRow
          label="Learned habits"
          description="None yet. It takes ten prompts you type after a reply, and up to a day."
        />
      ) : (
        <>
          <SettingRow
            label="Learned habits"
            description="Remove a line that is wrong, and the model is told not to write it again."
          >
            <Button
              ref={foldRef}
              aria-expanded={isOpen}
              aria-label={`Learned habits: ${String(habits.length)}`}
              className="group"
              onClick={() => {
                setIsOpen(!isOpen);
              }}
            >
              <span className="flex items-center gap-2 tabular-nums">
                {habits.length}
                <FoldChevron open={isOpen} />
              </span>
            </Button>
          </SettingRow>
          <Collapse open={isOpen}>
            {habits.map((habit) => (
              <SettingRow key={habit} label={habit}>
                <Button
                  variant="ghost"
                  size="sm"
                  aria-label={`Remove: ${habit}`}
                  onClick={change(() => {
                    removeHabit(habit);
                  }, habits.length - 1)}
                >
                  Remove
                </Button>
              </SettingRow>
            ))}
            <SettingRow
              label="Forget all of them"
              description="New ones are learned only from what you type from then on."
            >
              <Button variant="ghost" size="sm" onClick={change(clearHabits, 0)}>
                Forget all
              </Button>
            </SettingRow>
          </Collapse>
        </>
      )}
    </div>
  );
}

function SkippedRepositories() {
  const { skipped, workspaces } = useStoreSelector(
    (state) => ({
      skipped: state.suggestionSettings?.leftOut,
      workspaces: state.workspaceCwds,
    }),
    shallowEqual,
  );
  const [isOpen, setIsOpen] = useState(false);
  const fieldRef = useRef<HTMLButtonElement>(null);
  const chosen = skipped ?? [];
  let summary = 'None';
  if (chosen.length === 1) summary = workspaceName(chosen[0]);
  else if (chosen.length > 1) summary = `${String(chosen.length)} skipped`;
  return (
    <SettingRow
      label="Skipped repositories"
      description="Their chats are not read for tasks, habits or memory, nor sent for predictions."
    >
      <Button
        ref={fieldRef}
        aria-haspopup="menu"
        aria-expanded={isOpen}
        aria-label={`Skipped repositories: ${summary}`}
        disabled={!skipped}
        onClick={() => {
          setIsOpen(!isOpen);
        }}
      >
        <span className="flex items-center gap-2">
          <span className="max-w-36 truncate">{summary}</span>
          <ChevronDown aria-hidden="true" className="size-icon-sm shrink-0 text-muted" />
        </span>
      </Button>
      <Menu
        open={isOpen}
        onClose={() => {
          setIsOpen(false);
        }}
        anchorRef={fieldRef}
        label="Skipped repositories"
      >
        {uniqueRepositoryWorkspaceCwds([...chosen, ...workspaces]).map((repository) => {
          // A folder inside a skipped repository is skipped with it.
          const isSkipped = chosen.some((home) => pathWithin(repository, home));
          return (
            <Menu.Item
              key={repository}
              role="menuitemcheckbox"
              checked={isSkipped}
              title={repository}
              onSelect={() => {
                leaveOutRepository(repository, !isSkipped);
              }}
            >
              <span className="min-w-0 flex-1 truncate">{workspaceName(repository)}</span>
            </Menu.Item>
          );
        })}
      </Menu>
    </SettingRow>
  );
}

function HiddenTasks() {
  const hidden = useStoreSelector((state) => state.hiddenTasks);
  const isKnown = useStoreSelector((state) => state.suggestionSettings !== null);
  const [isOpen, setIsOpen] = useState(false);
  const foldRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (isKnown) listHiddenTasks();
  }, [isKnown]);
  if (hidden.length === 0) return null;
  return (
    <>
      <SettingRow label="Hidden tasks" description="Not suggested again until you restore them.">
        <Button
          ref={foldRef}
          aria-expanded={isOpen}
          aria-label={`Hidden tasks: ${String(hidden.length)}`}
          className="group"
          onClick={() => {
            setIsOpen(!isOpen);
          }}
        >
          <span className="flex items-center gap-2 tabular-nums">
            {hidden.length}
            <FoldChevron open={isOpen} />
          </span>
        </Button>
      </SettingRow>
      <Collapse open={isOpen}>
        {hidden.map(({ workspace, key, title }) => (
          <SettingRow
            key={`${workspace}:${key}`}
            label={title}
            description={workspaceName(workspace)}
          >
            <Button
              variant="ghost"
              size="sm"
              aria-label={`Restore ${title}`}
              onClick={() => {
                restoreSuggestedTask(workspace, key);
                // This row goes away, and the keyboard goes on from the list's own button.
                foldRef.current?.focus();
              }}
            >
              Restore
            </Button>
          </SettingRow>
        ))}
      </Collapse>
    </>
  );
}

function ClearButton({ disabled }: { disabled: boolean }) {
  const [step, setStep] = useState<'start' | 'asking' | 'answered'>('start');
  useEscapeLayer(step === 'asking', () => {
    setStep('answered');
  });
  if (step !== 'asking') {
    return (
      <Button
        key="clear"
        disabled={disabled}
        // The answered buttons are gone, and the keyboard goes on from here.
        autoFocus={step === 'answered'}
        onClick={() => {
          setStep('asking');
        }}
      >
        Clear
      </Button>
    );
  }
  const answer = (isSure: boolean) => () => {
    if (isSure) clearSuggestedTasks();
    setStep('answered');
  };
  return (
    <div className="flex shrink-0 items-center gap-2">
      <Button key="cancel" variant="ghost" autoFocus onClick={answer(false)}>
        Cancel
      </Button>
      <Button variant="danger" onClick={answer(true)}>
        Clear all
      </Button>
    </div>
  );
}
