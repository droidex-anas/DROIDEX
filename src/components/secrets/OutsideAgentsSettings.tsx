import { useCallback, useEffect, useState } from 'react';
import { CircleAlert } from '@droidex/icons';
import {
  OUTSIDE_AGENT_HARNESSES,
  type OutsideAgentHarness,
  type OutsideAgentSummary,
  type OutsideChatAccess,
} from '@droidex/protocol';
import { PROVIDER_LABELS, PROVIDER_MARKS } from '../../features/providers/providerIdentity';
import { useHarnessClis } from '../../hooks/useHarnessClis';
import type { OutsideAgentsListing } from '../../lib/desktopContract';
import { secretVault } from '../../lib/secrets';
import { formatRelativeTime } from '../../lib/time';
import { ModelIcon } from '../ModelIcon';
import { SettingRow } from '../settingsKit';
import { Button } from '../ui/Button';
import { Card } from '../ui/Card';
import { SectionHeader } from '../ui/SectionHeader';
import { Select, type SelectOption } from '../ui/Select';
import { useVaultAction } from './useVaultAction';

/**
 * Settings › Secrets › Agents outside DROIDEX: Claude Code and Codex in the
 * user's own terminal. Connect puts DROIDEX into that tool's own settings;
 * every run it asks for still waits for the user's OK here.
 */
export function OutsideAgentsSettings() {
  const [vault] = useState(secretVault);
  const [listing, setListing] = useState<OutsideAgentsListing | null>(null);
  const [unreadable, setUnreadable] = useState(false);
  const clis = useHarnessClis();
  const { busy, error, run } = useVaultAction<OutsideAgentHarness | 'port' | 'chats'>();

  const refresh = useCallback(async () => {
    if (!vault) return;
    try {
      setListing(await vault.clients.list());
      setUnreadable(false);
    } catch {
      // A list that can no longer be read is not shown as if it were current.
      setUnreadable(true);
      setListing(null);
    }
  }, [vault]);

  useEffect(() => {
    void refresh();
    return vault?.onChanged(() => void refresh());
  }, [vault, refresh]);

  if (!vault || (!listing && !unreadable)) return null;
  const { clients } = vault;
  const header = (
    <SectionHeader
      title="Agents outside DROIDEX"
      description="Claude Code and Codex in your terminal can use these secrets too. They never see a value, and every command waits for your OK here."
    />
  );
  if (!listing) {
    return (
      <section className="mt-10">
        {header}
        <p className="text-caption text-danger" role="alert">
          Your connected agents could not be read. Unlock the keychain and restart DROIDEX.
        </p>
      </section>
    );
  }

  return (
    <section className="mt-10">
      {header}

      {listing.listenError && (
        <div className="mb-3 flex items-center gap-2 rounded-lg bg-warning-soft px-3 py-2.5 text-body text-primary">
          <CircleAlert className="size-icon-md shrink-0 text-warning" aria-hidden />
          <span className="min-w-0 flex-1 text-pretty">
            {listing.listenError} Your agents cannot reach DROIDEX until it moves.
          </span>
          <Button
            size="sm"
            loading={busy === 'port'}
            disabled={busy !== null && busy !== 'port'}
            onClick={() => void run('port', () => clients.movePort())}
          >
            Use another port
          </Button>
        </div>
      )}

      <Card>
        {OUTSIDE_AGENT_HARNESSES.map((harness) => (
          <HarnessRow
            key={harness}
            harness={harness}
            agent={listing.agents.find((agent) => agent.harness === harness)}
            installed={clis?.some((cli) => cli.provider === harness && cli.installed)}
            busy={busy === harness}
            // One change at a time: another row waits instead of dropping its click.
            locked={busy !== null && busy !== harness}
            accessLocked={busy !== null}
            onConnect={() => void run(harness, () => clients.connect({ harness }))}
            onDisconnect={() => void run(harness, () => clients.disconnect({ harness }))}
            onChatAccess={(chatAccess) =>
              void run('chats', () => clients.setChatAccess({ harness, chatAccess }))
            }
          />
        ))}
      </Card>
      {error && (
        <p className="mt-2 text-caption text-danger" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}

function HarnessRow({
  harness,
  agent,
  installed,
  busy,
  locked,
  accessLocked,
  onConnect,
  onDisconnect,
  onChatAccess,
}: {
  harness: OutsideAgentHarness;
  agent?: OutsideAgentSummary;
  /** Undefined while DROIDEX is still looking for the CLI. */
  installed?: boolean;
  busy: boolean;
  locked: boolean;
  accessLocked: boolean;
  onConnect: () => void;
  onDisconnect: () => void;
  onChatAccess: (chatAccess: OutsideChatAccess) => void;
}) {
  const label = (
    <span className="inline-flex items-center gap-2">
      <ModelIcon provider={PROVIDER_MARKS[harness]} size={15} />
      {PROVIDER_LABELS[harness]}
    </span>
  );
  if (!agent && installed === false) {
    return (
      <SettingRow label={label} description="Not installed on this Mac.">
        <span />
      </SettingRow>
    );
  }

  if (!agent) {
    return (
      <SettingRow label={label} description="Not connected">
        <Button
          size="sm"
          loading={busy}
          disabled={locked || installed === undefined}
          onClick={onConnect}
        >
          Connect
        </Button>
      </SettingRow>
    );
  }

  return (
    <>
      <SettingRow label={label} description={connectedLine(agent)}>
        <Button variant="ghost" size="sm" loading={busy} disabled={locked} onClick={onDisconnect}>
          Disconnect
        </Button>
      </SettingRow>
      {agent.chatToolsInstalled ? (
        <SettingRow
          label="Chats"
          description={`Lets ${PROVIDER_LABELS[harness]} list, read, start and message your sidebar chats, up to this autonomy.`}
        >
          <Select
            label={`${PROVIDER_LABELS[harness]} chats`}
            value={agent.chatAccess}
            className="w-36"
            options={CHAT_ACCESS_OPTIONS}
            disabled={accessLocked}
            onChange={onChatAccess}
          />
        </SettingRow>
      ) : (
        <SettingRow
          label="Chats"
          description={`Connected before chats could be shared. Reconnect to give ${PROVIDER_LABELS[harness]} your sidebar chats.`}
        >
          <Button size="sm" loading={busy} disabled={locked} onClick={onConnect}>
            Reconnect
          </Button>
        </SettingRow>
      )}
    </>
  );
}

const CHAT_ACCESS_OPTIONS: readonly SelectOption<OutsideChatAccess>[] = [
  { value: 'none', label: 'Not allowed' },
  { value: 'off', label: 'Off' },
  { value: 'low', label: 'Low' },
  { value: 'medium', label: 'Medium' },
  { value: 'high', label: 'High' },
];

function connectedLine(agent: OutsideAgentSummary): string {
  const relative = agent.lastUsedAt && formatRelativeTime(agent.lastUsedAt, Date.now());
  if (!relative) return 'Connected · not used yet';
  return relative === 'now' ? 'Connected · used just now' : `Connected · used ${relative} ago`;
}
