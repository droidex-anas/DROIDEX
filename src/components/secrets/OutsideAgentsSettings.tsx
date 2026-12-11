import { useCallback, useEffect, useRef, useState } from 'react';
import { AnimatePresence } from 'framer-motion';
import { CircleAlert, Ellipsis, SquareTerminal } from '@droidex/icons';
import type { OutsideAgentHarness, OutsideAgentSummary } from '@droidex/protocol';
import type { OutsideAgentsListing } from '../../lib/desktopContract';
import { secretVault } from '../../lib/secrets';
import { formatRelativeTime } from '../../lib/time';
import { Button } from '../ui/Button';
import { Card } from '../ui/Card';
import { Menu } from '../ui/Menu';
import { SectionHeader } from '../ui/SectionHeader';
import {
  ConnectAgentDialog,
  DisconnectAgentDialog,
  RenameAgentDialog,
} from './OutsideAgentDialogs';
import { useVaultAction } from './useVaultAction';

const HARNESS_NAME: Record<OutsideAgentHarness, string> = {
  claude: 'Claude Code',
  codex: 'Codex',
};

type Open =
  | { kind: 'connected'; client: OutsideAgentSummary; url: string; token: string }
  | { kind: 'rename' | 'disconnect'; client: OutsideAgentSummary }
  | null;

/**
 * Settings › Secrets › Agents outside DROIDEX: the Claude Code and Codex CLIs
 * in the user's terminal that may use the saved secrets, each with its own
 * token. Every run they ask for still waits for the user's OK in DROIDEX.
 */
export function OutsideAgentsSettings() {
  const [vault] = useState(secretVault);
  const [listing, setListing] = useState<OutsideAgentsListing | null>(null);
  const [open, setOpen] = useState<Open>(null);
  const { busy, error, run } = useVaultAction<OutsideAgentHarness | 'port'>();

  const refresh = useCallback(async () => {
    if (vault) setListing(await vault.clients.list());
  }, [vault]);

  useEffect(() => {
    void refresh();
    return vault?.onChanged(() => void refresh());
  }, [vault, refresh]);

  if (!vault || !listing) return null;
  const { clients } = vault;

  const connect = (harness: OutsideAgentHarness) =>
    run(harness, async () => {
      const created = await clients.create({ harness });
      if (created.ok) setOpen({ kind: 'connected', ...created });
      return created.ok ? { ok: true } : created;
    });
  const close = () => {
    setOpen(null);
  };

  return (
    <section className="mt-10">
      <SectionHeader
        title="Agents outside DROIDEX"
        description="Let Claude Code or Codex in your own terminal use these secrets. They never see a value, and every command still waits for your OK here."
      />

      {listing.listenError && (
        <div className="mb-3 flex items-center gap-2 rounded-lg bg-warning-soft px-3 py-2.5 text-body text-primary">
          <CircleAlert className="size-icon-md shrink-0 text-warning" aria-hidden />
          <span className="min-w-0 flex-1 text-pretty">
            {listing.listenError} Connected agents cannot reach DROIDEX until it moves, and each
            needs setting up again after.
          </span>
          <Button
            size="sm"
            loading={busy === 'port'}
            onClick={() => void run('port', () => clients.movePort())}
          >
            Use another port
          </Button>
        </div>
      )}

      {listing.clients.length > 0 && (
        <Card className="mb-3">
          {listing.clients.map((client) => (
            <AgentRow
              key={client.id}
              client={client}
              onOpen={(kind) => {
                setOpen({ kind, client });
              }}
            />
          ))}
        </Card>
      )}

      <div className="flex items-center gap-2">
        {(['claude', 'codex'] as const).map((harness) => (
          <Button
            key={harness}
            loading={busy === harness}
            busy={busy !== null}
            onClick={() => void connect(harness)}
          >
            Connect {HARNESS_NAME[harness]}
          </Button>
        ))}
      </div>
      {error && (
        <p className="mt-2 text-caption text-danger" role="alert">
          {error}
        </p>
      )}

      <AnimatePresence>
        {open?.kind === 'connected' && (
          <ConnectAgentDialog
            client={open.client}
            url={open.url}
            token={open.token}
            onClose={close}
          />
        )}
        {open?.kind === 'rename' && (
          <RenameAgentDialog
            client={open.client}
            onRename={(name) => clients.rename({ id: open.client.id, name })}
            onClose={close}
          />
        )}
        {open?.kind === 'disconnect' && (
          <DisconnectAgentDialog
            client={open.client}
            onDisconnect={() => clients.revoke({ id: open.client.id })}
            onClose={close}
          />
        )}
      </AnimatePresence>
    </section>
  );
}

function AgentRow({
  client,
  onOpen,
}: {
  client: OutsideAgentSummary;
  onOpen: (kind: 'rename' | 'disconnect') => void;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const moreRef = useRef<HTMLButtonElement>(null);
  const relative = client.lastUsedAt && formatRelativeTime(client.lastUsedAt, Date.now());
  let used = 'not used yet';
  if (relative) used = relative === 'now' ? 'used just now' : `used ${relative} ago`;

  return (
    <div className="flex items-center gap-2.5 px-4 py-3.5">
      <SquareTerminal className="size-icon-md shrink-0 text-secondary" aria-hidden />
      <div className="min-w-0 flex-1">
        <div className="truncate text-body-strong text-primary">{client.name}</div>
        <div className="mt-0.5 truncate text-caption tabular-nums text-muted">
          {HARNESS_NAME[client.harness]} · {used}
        </div>
      </div>
      <Button
        ref={moreRef}
        variant="ghost"
        size="sm"
        icon={Ellipsis}
        aria-label={`More for ${client.name}`}
        aria-expanded={menuOpen}
        onClick={() => {
          setMenuOpen((current) => !current);
        }}
      />
      <Menu
        open={menuOpen}
        onClose={() => {
          setMenuOpen(false);
        }}
        anchorRef={moreRef}
        label={client.name}
        placement="bottom-end"
      >
        <Menu.Item
          onSelect={() => {
            onOpen('rename');
          }}
        >
          Rename
        </Menu.Item>
        <Menu.Divider />
        <Menu.Item
          danger
          onSelect={() => {
            onOpen('disconnect');
          }}
        >
          Disconnect
        </Menu.Item>
      </Menu>
    </div>
  );
}
