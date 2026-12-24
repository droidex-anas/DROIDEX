import { useEffect, useRef, useState } from 'react';
import { ChevronDown } from '@droidex/icons';
import { SettingRow } from '../../components/settingsKit';
import { Switch } from '../../components/Switch';
import { Badge } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { Collapse, FoldChevron } from '../../components/ui/Collapse';
import { Menu } from '../../components/ui/Menu';
import { PageHeader } from '../../components/ui/Page';
import { SectionHeader } from '../../components/ui/SectionHeader';
import { useEscapeLayer } from '../../components/ui/useEscapeLayer';
import { shallowEqual, useStoreSelector } from '../../hooks/useStore';
import {
  clearSuggestedTasks,
  configureSuggestions,
  leaveOutRepository,
  listHiddenTasks,
  restoreSuggestedTask,
} from '../../lib/commands';
import { pathWithin, uniqueRepositoryWorkspaceCwds, workspaceName } from '../../lib/workspaces';
import { PredictionModelPicker } from './PredictionModelPicker';

export function SuggestionsSettings() {
  const settings = useStoreSelector((state) => state.suggestionSettings);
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
          label="Prediction model"
          description="It is sent your last prompt and the reply, and stays quiet when only you know what comes next. Automatic is Haiku in Claude Code chats and Luna in Codex chats, and predicts nowhere else. One you pick predicts in every chat."
        >
          <PredictionModelPicker
            chosen={settings?.predictionModel ?? null}
            disabled={!settings?.predictions}
          />
        </SettingRow>
        <SettingRow
          label="Suggested tasks"
          description="A new chat shows work earlier chats left open in that repository. Agents write each one up as they find it, which adds a little to their replies. Applies to agents started after you change it."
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
      </Card>
      <SectionHeader title="Your chats" />
      <Card className="mb-8">
        <SkippedRepositories />
        <HiddenTasks />
        <SettingRow
          label="Clear suggestion data"
          description="Forgets the tasks agents wrote, what was found and what you hid. Your chats stay."
        >
          <ClearButton disabled={!settings} />
        </SettingRow>
      </Card>
    </>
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
      description="Their chats are not read for tasks or memory, nor sent for predictions."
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
        placement="bottom-end"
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
