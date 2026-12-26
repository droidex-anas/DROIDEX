import { useRef, useState } from 'react';
import type { BotSnapshot } from '@droidex/protocol';
import { bot } from '../../../features/bot/bot';
import { PROVIDER_MARKS } from '../../../features/providers/providerIdentity';
import { ModelIcon } from '../../ModelIcon';
import { Switch } from '../../Switch';
import { Row } from '../../ui/Row';
import { allow, harnessOf, isFor, isOn, loginKey } from '../accounts';
import { nameOf } from '../botView';
import { BOT_AGENTS } from '../kit/botAgents';
import { keptText, ShareSlider } from '../kit/ShareSlider';
import { attempt, saveDelegation } from './act';
import { SettingsGroup } from './SettingsGroup';
import { WhoDoesWhat } from './WhoDoesWhat';

/** Who the bot may hand work to, and how much of your plans it may use. */
export function DelegationSettings({ snapshot }: { snapshot: BotSnapshot }) {
  return (
    <>
      <Team snapshot={snapshot} />
      <Share snapshot={snapshot} />
    </>
  );
}

function Team({ snapshot }: { snapshot: BotSnapshot }) {
  const { customize, delegation, home } = snapshot;
  const thinksOn = home.settings && loginKey(home.settings.login);
  const accounts = BOT_AGENTS.flatMap((agent) => harnessOf(customize, agent)?.logins ?? []);
  return (
    <SettingsGroup title="Works with">
      {accounts.map(({ login, label, connected, reason }) => {
        const key = loginKey(login);
        // It has to think with something, so that one stays until you pick another.
        const thinking = key === thinksOn;
        return (
          <Row
            key={key}
            icon={<ModelIcon provider={PROVIDER_MARKS[login.provider]} size={16} />}
            label={
              connected ? (
                label
              ) : (
                <>
                  <span className="block truncate text-muted">{label}</span>
                  <span className="block truncate text-caption text-muted">
                    {reason ?? 'Not ready.'}
                  </span>
                </>
              )
            }
            title={reason}
            meta={connected && thinking ? `${nameOf(snapshot)} thinks with it` : undefined}
            trailing={
              connected && (
                <Switch
                  label={label}
                  checked={isOn(delegation.logins, login)}
                  disabled={thinking}
                  onChange={(enabled) => {
                    void attempt(
                      saveDelegation({
                        logins: allow(delegation.logins, [login], enabled),
                        // Work set aside for one you turn off would wait for it forever.
                        ...(!enabled && {
                          pins: delegation.pins.filter((pin) => !isFor(pin, login)),
                        }),
                      }),
                    );
                  }}
                />
              )
            }
          />
        );
      })}
      <WhoDoesWhat snapshot={snapshot} />
    </SettingsGroup>
  );
}

/** The slider for how much of your plans the bot may use, and what that leaves you. */
export function ShareControl({ quotaShare }: { quotaShare: number }) {
  // Follows your hand, and is saved once you let go.
  const [dragged, setDragged] = useState<number | null>(null);
  const share = dragged ?? quotaShare;
  const letGoAt = useRef<number | null>(null);
  const settle = async () => {
    if (dragged === null) return;
    const saving = letGoAt.current !== null;
    letGoAt.current = dragged;
    // A second save over the same revision would be refused, so the one under way takes it on.
    if (saving) return;
    let saved: number;
    do {
      saved = letGoAt.current;
      if (saved !== bot.getState().snapshot?.delegation.quotaShare)
        await attempt(saveDelegation({ quotaShare: saved }));
    } while (saved !== letGoAt.current);
    letGoAt.current = null;
    setDragged((current) => (current === saved ? null : current));
  };
  return (
    <>
      <ShareSlider
        share={share}
        onShare={setDragged}
        onSettle={() => {
          void settle();
        }}
      />
      <p className="flex justify-between pt-2 text-caption tabular-nums text-muted">
        <span>{share}%</span>
        <span>{keptText(share)}</span>
      </p>
    </>
  );
}

function Share({ snapshot }: { snapshot: BotSnapshot }) {
  const { quotaShare, extraUsage, unmetered } = snapshot.delegation;
  return (
    <SettingsGroup title="Share of your plans">
      <div className="px-3 pb-2 pt-1">
        <ShareControl quotaShare={quotaShare} />
      </div>
      <Row
        label="Spend paid extra usage"
        trailing={
          <Switch
            label="Spend paid extra usage"
            checked={extraUsage}
            onChange={(next) => {
              void attempt(saveDelegation({ extraUsage: next }));
            }}
          />
        }
      />
      <Row
        label="Use agents that show no usage"
        trailing={
          <Switch
            label="Use agents that show no usage"
            checked={unmetered}
            onChange={(next) => {
              void attempt(saveDelegation({ unmetered: next }));
            }}
          />
        }
      />
    </SettingsGroup>
  );
}
