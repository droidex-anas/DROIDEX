import { useRef, useState } from 'react';
import type { BotLogin, BotSnapshot } from '@droidex/protocol';
import { PROVIDER_LABELS } from '../../../features/providers/providerIdentity';
import { Button } from '../../ui/Button';
import { Dialog, DialogActions, DialogTitle } from '../../ui/Dialog';
import { Row, RowCaret } from '../../ui/Row';
import { SegmentedControl } from '../../ui/SegmentedControl';
import {
  accountName,
  homeOf,
  loginKey,
  usable,
  whyNotThinking,
  type HomeSettings,
} from '../accounts';
import { modelNameOf, nameOf } from '../botView';
import { HOME_AGENTS } from '../kit/botAgents';
import { attempt, saveHome, type HomeChanges } from './act';
import { HomeEffort, ModelMark, ModelMenu } from './HomeControls';
import { SettingsGroup } from './SettingsGroup';

/** What it is moving to while a change is under way, else what it runs on. */
function wantedSettings({ home }: BotSnapshot): { wanted?: HomeSettings; moving: boolean } {
  const { settings, request, switching } = home;
  if (switching) return { wanted: switching.target, moving: true };
  const moving = Object.values(request?.fields ?? {}).some(({ state }) => state === 'pending');
  if (!moving || !settings || !request) return { wanted: settings, moving };
  const { login, modelId, reasoningEffort } = request.changes;
  return {
    wanted: {
      login: login ?? settings.login,
      // Another account starts on a model of its own, and another model at its own effort.
      modelId: modelId ?? (login ? undefined : settings.modelId),
      reasoningEffort: reasoningEffort ?? (login || modelId ? undefined : settings.reasoningEffort),
    },
    moving,
  };
}

/** What the bot itself runs on: the agent, its account, its model and how hard it thinks. */
export function ThinksWith({ snapshot }: { snapshot: BotSnapshot }) {
  const { customize, delegation, home: current } = snapshot;
  const modelRow = useRef<HTMLButtonElement>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  /** The last change asked for here; an older one's refusal is old news. */
  const [asked, setAsked] = useState<string | null>(null);
  /** The account you picked, until you say yes to moving there. */
  const [moveTo, setMoveTo] = useState<BotLogin | null>(null);

  const { wanted, moving } = wantedSettings(snapshot);
  const home = wanted && homeOf(customize, wanted);
  const provider = wanted?.login.provider;
  const name = nameOf(snapshot);
  const modelName = wanted?.modelId
    ? modelNameOf(snapshot, wanted.login, wanted.modelId)
    : 'Its usual model';
  const accounts = provider ? usable(customize, delegation.logins, provider) : [];

  const change = async (changes: HomeChanges) => {
    const receipt = await attempt(saveHome(changes));
    if (receipt) setAsked(receipt.requestId);
  };

  const { request } = current;
  const refused =
    request?.requestId === asked
      ? Object.values(request.fields).find((field) => field.state === 'rejected')
      : undefined;
  let note = `${name} needs Codex, Claude Code or Droid signed in to think.`;
  if (home) note = 'You can move it anytime. Your conversation carries on.';
  if (moving && provider)
    note = `Moving to ${wanted.modelId ? modelName : PROVIDER_LABELS[provider]}. ${name} finishes what it is saying first.`;

  return (
    <SettingsGroup title="Thinks with">
      <SegmentedControl
        label="Thinks with"
        fill
        disabled={moving}
        value={HOME_AGENTS.find((agent) => agent === provider) ?? ''}
        onChange={(agent) => {
          const login = usable(customize, delegation.logins, agent).at(0);
          if (login) setMoveTo(login);
        }}
        options={HOME_AGENTS.map((agent) => {
          const reason = whyNotThinking(customize, delegation.logins, agent);
          const label = PROVIDER_LABELS[agent];
          return {
            value: agent,
            text: label,
            label: reason ? `${label}\n${reason}` : label,
            disabled: reason !== null,
          };
        })}
        className="mx-3 mb-1 mt-1"
      />
      {home && accounts.length > 1 && (
        <SegmentedControl
          label="Account"
          fill
          disabled={moving}
          value={loginKey(home.login)}
          onChange={(key) => {
            const login = accounts.find((one) => loginKey(one) === key);
            if (login) setMoveTo(login);
          }}
          options={accounts.map((login) => ({
            value: loginKey(login),
            label: accountName(customize, login),
          }))}
          className="mx-3 mb-1"
        />
      )}
      {home && home.models.length > 0 && (
        <>
          <Row
            ref={modelRow}
            icon={<ModelMark model={home.model} provider={home.login.provider} />}
            label={modelName}
            trailing={<RowCaret open={menuOpen} />}
            aria-label={`Model: ${modelName}`}
            aria-haspopup="dialog"
            aria-expanded={menuOpen}
            disabled={moving}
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
              if (model !== home.model) void change({ modelId: model.id });
            }}
          />
          <div className="px-2" inert={moving}>
            <HomeEffort
              home={home}
              onEffort={(reasoningEffort) => {
                void change({ reasoningEffort });
              }}
            />
          </div>
        </>
      )}
      <p
        role="status"
        className={`px-3 pt-2 text-caption ${refused ? 'text-danger' : 'text-muted'}`}
      >
        {refused?.reason ?? note}
      </p>
      {moveTo && (
        <MoveDialog
          name={name}
          to={accountName(customize, moveTo)}
          onCancel={() => {
            setMoveTo(null);
          }}
          onMove={() => {
            setMoveTo(null);
            void change({ login: moveTo });
          }}
        />
      )}
    </SettingsGroup>
  );
}

/** Another agent answers from then on, and its plan pays, so a stray press only asks. */
function MoveDialog({
  name,
  to,
  onCancel,
  onMove,
}: {
  name: string;
  to: string;
  onCancel: () => void;
  onMove: () => void;
}) {
  const move = useRef<HTMLButtonElement>(null);
  return (
    <Dialog onClose={onCancel} initialFocusRef={move} aria-describedby="bot-move-description">
      <DialogTitle>
        Move {name} to {to}?
      </DialogTitle>
      <p id="bot-move-description" className="mt-3 text-pretty text-body text-secondary">
        {name} thinks with {to} from the next message on, and uses that plan. Your conversation and
        what it remembers come along.
      </p>
      <DialogActions>
        <Button variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
        <Button ref={move} variant="primary" onClick={onMove}>
          Move
        </Button>
      </DialogActions>
    </Dialog>
  );
}
