import { useEffect, useState } from 'react';
import type { SuggestedTaskChoice } from '@droidex/protocol';
import { Dropdown, SettingRow } from '../../components/settingsKit';
import { Switch } from '../../components/Switch';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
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
import { workspaceName } from '../../lib/workspaces';

const HIDDEN_AS: Record<SuggestedTaskChoice, string> = {
  snoozed: 'Not now',
  done: 'Done',
  dismissed: 'Don’t suggest',
};

export function SuggestedTaskSettings() {
  const { settings, hidden, workspaces, isConnected } = useStoreSelector(
    (state) => ({
      settings: state.suggestionSettings,
      hidden: state.hiddenTasks,
      workspaces: state.workspaceCwds,
      isConnected: state.connection === 'connected',
    }),
    shallowEqual,
  );
  useEffect(() => {
    if (isConnected) listHiddenTasks();
  }, [isConnected]);
  const leftOut = settings?.leftOut ?? [];
  const others = workspaces.filter((cwd) => !leftOut.includes(cwd));

  return (
    <>
      <Card className="mb-8">
        <SettingRow
          label="Suggested tasks"
          description="A new chat shows up to three pieces of work your earlier chats left open in that repository. Found on this computer without a model, so it uses no tokens. Turning this off stops the reading too."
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
          label="Repositories to leave out"
          description="Their chats are not read for tasks, nor for memory."
        >
          <Dropdown
            value=""
            placeholder="Leave out…"
            ariaLabel="Leave out a repository"
            options={others.map((cwd) => ({ value: cwd, label: workspaceName(cwd) }))}
            onChange={(cwd) => {
              leaveOutRepository(cwd, true);
            }}
          />
        </SettingRow>
        {leftOut.map((repository) => (
          <SettingRow key={repository} label={workspaceName(repository)} description={repository}>
            <Button
              variant="ghost"
              size="sm"
              aria-label={`Read ${workspaceName(repository)} again`}
              onClick={() => {
                leaveOutRepository(repository, false);
              }}
            >
              Read again
            </Button>
          </SettingRow>
        ))}
        <SettingRow
          label="Clear suggestion data"
          description="Forgets every task found and everything you put away. Your chats stay, so work still open in them is found again."
        >
          <ClearButton />
        </SettingRow>
      </Card>
      <SectionHeader title="Hidden tasks" />
      <Card className="mb-8">
        {hidden.length === 0 && (
          <SettingRow
            label="None"
            description="Tasks you put away on the new chat screen are listed here."
          >
            {null}
          </SettingRow>
        )}
        {hidden.map(({ workspace, key, title, choice }) => (
          <SettingRow
            key={`${workspace}:${key}`}
            label={title}
            description={`${HIDDEN_AS[choice]} · ${workspaceName(workspace)}`}
          >
            <Button
              variant="ghost"
              size="sm"
              aria-label={`Restore ${title}`}
              onClick={() => {
                restoreSuggestedTask(workspace, key);
              }}
            >
              Restore
            </Button>
          </SettingRow>
        ))}
      </Card>
    </>
  );
}

function ClearButton() {
  const [step, setStep] = useState<'start' | 'asking' | 'answered'>('start');
  useEscapeLayer(step === 'asking', () => {
    setStep('answered');
  });
  if (step !== 'asking') {
    return (
      <Button
        key="clear"
        size="sm"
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
      <Button key="cancel" variant="ghost" size="sm" autoFocus onClick={answer(false)}>
        Cancel
      </Button>
      <Button variant="danger" size="sm" onClick={answer(true)}>
        Clear all
      </Button>
    </div>
  );
}
