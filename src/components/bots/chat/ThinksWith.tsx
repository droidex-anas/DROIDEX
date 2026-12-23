import { useRef, useState } from 'react';
import { shortModelName } from '../../ModelIcon';
import { Row, RowCaret } from '../../ui/Row';
import { SegmentedControl } from '../../ui/SegmentedControl';
import { AGENT_LABELS, HOME_AGENTS } from '../kit/botAgents';
import { whyNotThinking } from '../welcome/team';
import { setHome } from './chatStore';
import { HomeEffort, ModelMark, ModelMenu } from './HomeControls';
import { SettingsGroup } from './SettingsGroup';
import { homeSettings } from './useHome';
import type { AgentSettings } from './DelegationSettings';

/** What the bot itself runs on: the agent, its model and how hard it thinks. */
export function ThinksWith({ chat, statuses, team, home }: AgentSettings) {
  const modelRow = useRef<HTMLButtonElement>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const modelName = shortModelName(home?.model?.displayName ?? '');

  return (
    <SettingsGroup title="Thinks with">
      <SegmentedControl
        label="Thinks with"
        fill
        value={home?.provider ?? ''}
        onChange={(provider) => {
          setHome({ login: { provider } });
        }}
        options={HOME_AGENTS.map((agent) => {
          const reason = whyNotThinking(agent, team, statuses);
          const name = AGENT_LABELS[agent];
          return {
            value: agent,
            text: name,
            label: reason ? `${name}\n${reason}` : name,
            disabled: reason !== null,
          };
        })}
        className="mx-3 mb-1 mt-1"
      />
      {home && home.models.length > 0 && (
        <>
          <Row
            ref={modelRow}
            icon={<ModelMark model={home.model} provider={home.provider} />}
            label={modelName}
            trailing={<RowCaret open={menuOpen} />}
            aria-label={`Model: ${modelName}`}
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            onClick={() => {
              setMenuOpen((open) => !open);
            }}
          />
          <ModelMenu
            open={menuOpen}
            onClose={() => {
              setMenuOpen(false);
            }}
            anchorRef={modelRow}
            home={home}
            models={home.models}
            onPick={(model) => {
              setHome({ login: { provider: home.provider }, modelId: model.id });
            }}
          />
          <div className="px-2">
            <HomeEffort
              home={home}
              onEffort={(reasoningEffort) => {
                setHome({ ...homeSettings(home), reasoningEffort });
              }}
            />
          </div>
        </>
      )}
      <p className="px-3 pt-2 text-caption text-muted">
        {home
          ? 'Switch whenever you like. Your conversation carries on.'
          : `${chat.name} needs Codex, Claude Code or Droid signed in to think.`}
      </p>
    </SettingsGroup>
  );
}
