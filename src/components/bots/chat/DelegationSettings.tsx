import { useState } from 'react';
import { Folder, FolderPlus } from '@droidex/icons';
import { pickDirectory } from '../../../lib/desktop';
import { toast } from '../../../lib/toast';
import { workspaceName } from '../../../lib/workspaces';
import { ModelIcon } from '../../ModelIcon';
import { Switch } from '../../Switch';
import type { AgentStatuses } from '../../onboarding/agents';
import { Row } from '../../ui/Row';
import { AGENT_LABELS, AGENT_MARKS, BOT_AGENTS, type BotAgent } from '../kit/botAgents';
import { keptText, ShareSlider } from '../kit/ShareSlider';
import { allow, canJoin, onTheTeam, statusOf, statusWord } from '../welcome/team';
import { checkoutRoot, useCheckouts } from '../welcome/useCheckouts';
import { setDelegation, type BotChatState } from './chatStore';
import { SettingsGroup } from './SettingsGroup';
import type { Home } from './useHome';

export interface AgentSettings {
  chat: BotChatState;
  statuses: AgentStatuses;
  team: readonly BotAgent[];
  home: Home | null;
}

/** What you decided in the welcome, for when you change your mind. */
export function DelegationSettings(settings: AgentSettings) {
  const { chat } = settings;
  const { quotaShare } = chat.delegation;
  return (
    <>
      <Team {...settings} />
      <Projects chat={chat} />
      <SettingsGroup title="Share of your plans">
        <div className="px-3 pt-1">
          <ShareSlider
            share={quotaShare}
            onShare={(share) => {
              setDelegation({ quotaShare: share });
            }}
          />
          <p className="flex justify-between pt-2 text-caption tabular-nums text-muted">
            <span>{quotaShare}%</span>
            <span>{keptText(quotaShare)}</span>
          </p>
        </div>
      </SettingsGroup>
    </>
  );
}

function Team({ chat, statuses, team, home }: AgentSettings) {
  const { logins } = chat.delegation;
  return (
    <SettingsGroup title="Works with">
      {BOT_AGENTS.map((agent) => {
        const status = statusOf(agent, statuses);
        const joinable = canJoin(status);
        // It has to think with something, so that one stays until you pick another.
        const thinking = agent === home?.provider;
        const word = status.state === 'ready' ? undefined : statusWord(status);
        return (
          <Row
            key={agent}
            icon={<ModelIcon provider={AGENT_MARKS[agent]} size={16} />}
            label={AGENT_LABELS[agent]}
            labelClassName={joinable ? undefined : 'text-muted'}
            meta={thinking ? `${chat.name} thinks with it` : word}
            trailing={
              joinable && (
                <Switch
                  label={AGENT_LABELS[agent]}
                  checked={team.includes(agent)}
                  disabled={thinking}
                  onChange={(enabled) => {
                    const next = allow(logins, agent, enabled);
                    setDelegation({ logins: next }, onTheTeam(next, statuses));
                  }}
                />
              )
            }
          />
        );
      })}
    </SettingsGroup>
  );
}

function Projects({ chat }: { chat: BotChatState }) {
  const checkouts = useCheckouts();
  const { workspaces } = chat.delegation;
  // Folders you chose stay on offer when you switch them off.
  const [offered, setOffered] = useState(workspaces);
  const folders = [...new Set([...checkouts, ...offered])];

  const choose = async () => {
    const folder = await pickDirectory();
    if (!folder) return;
    const root = await checkoutRoot(folder);
    if (!root) {
      toast.error('That folder isn’t in Git, so there’s nothing to branch off.');
      return;
    }
    setOffered([...offered, root]);
    if (!workspaces.includes(root)) setDelegation({ workspaces: [...workspaces, root] });
  };

  return (
    <SettingsGroup title="Works in">
      {folders.map((folder) => {
        const on = workspaces.includes(folder);
        return (
          <Row
            key={folder}
            icon={<Folder />}
            label={workspaceName(folder)}
            title={folder}
            trailing={
              <Switch
                label={workspaceName(folder)}
                checked={on}
                onChange={() => {
                  setDelegation({
                    workspaces: on
                      ? workspaces.filter((other) => other !== folder)
                      : [...workspaces, folder],
                  });
                }}
              />
            }
          />
        );
      })}
      <Row
        icon={<FolderPlus />}
        label="Choose a folder"
        labelClassName="text-secondary"
        onClick={() => {
          void choose();
        }}
      />
    </SettingsGroup>
  );
}
