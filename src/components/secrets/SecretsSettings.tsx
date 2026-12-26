import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { AnimatePresence } from 'framer-motion';
import { CircleAlert, Ellipsis, KeyRound } from '@droidex/icons';
import type { SecretSummary } from '@droidex/protocol';
import { listed, secretVault } from '../../lib/secrets';
import { SECRET_SERVICE_NAME, SECRET_STATUS } from './secretDetails';
import { formatRelativeTime } from '../../lib/time';
import { StatusText } from '../ui/StatusText';
import { Button } from '../ui/Button';
import { Card } from '../ui/Card';
import { EmptyState } from '../ui/EmptyState';
import { Menu } from '../ui/Menu';
import { PageHeader } from '../ui/Page';
import { SectionHeader } from '../ui/SectionHeader';
import { BrowserSignInsSettings } from '../../features/sign-ins/BrowserSignInsSettings';
import {
  AddSecretDialog,
  DeleteSecretDialog,
  RenameSecretDialog,
  ReplaceSecretDialog,
} from './SecretDialogs';
import { OutsideAgentsSettings } from './OutsideAgentsSettings';
import { useVaultAction } from './useVaultAction';

// Services DROIDEX can ask whether a token still works; the rest stay "Not checked".
// Keep in step with ENDPOINTS in electron/agentSecretChecks.cjs.
const CHECKABLE = new Set<SecretSummary['service']>(['github', 'openai', 'anthropic', 'npm']);

type Editing =
  | { kind: 'add' }
  | { kind: 'replace' | 'rename' | 'delete'; secret: SecretSummary }
  | null;

/** Settings › Passwords & keys: what agents may use, and whether it still works. Values never reach this page. */
export function SecretsSettings() {
  const [vault] = useState(secretVault);
  const [secrets, setSecrets] = useState<SecretSummary[] | null>(null);
  const [unavailable, setUnavailable] = useState<string | null>(null);
  const [editing, setEditing] = useState<Editing>(null);
  const checkAction = useVaultAction<string>();
  const [lastChecked, setLastChecked] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    if (!vault) return;
    const [available, listed] = await Promise.all([
      vault.available(),
      vault.list().catch(() => null),
    ]);
    if (!available.ok) setUnavailable(available.error);
    else setUnavailable(listed ? null : 'DROIDEX could not read your saved keys.');
    setSecrets(listed ?? []);
  }, [vault]);

  useEffect(() => {
    void refresh();
    return vault?.onChanged(() => void refresh());
  }, [vault, refresh]);

  // Opening the page refreshes, once, any status more than an hour old.
  const checkedOnOpen = useRef(false);
  useEffect(() => {
    if (!vault || !secrets || checkedOnOpen.current) return;
    checkedOnOpen.current = true;
    const hourAgo = Date.now() - 60 * 60 * 1000;
    for (const secret of secrets) {
      if (CHECKABLE.has(secret.service) && (secret.checkedAt ?? 0) < hourAgo)
        void vault.check({ id: secret.id });
    }
  }, [vault, secrets]);

  const check = (secret: SecretSummary) => {
    void checkAction.run(secret.id, () => {
      setLastChecked(secret.id);
      return vault?.check({ id: secret.id });
    });
  };

  const failing = secrets?.filter(
    (secret) => secret.status === 'expired' || secret.status === 'invalid',
  ).length;
  const close = () => {
    setEditing(null);
  };

  let content: ReactNode;
  if (secrets === null) {
    content = (
      <Card role="status" aria-label="Loading keys" className="skeleton-delayed">
        {(['34%', '42%'] as const).map((width) => (
          <div key={width} className="flex items-center gap-2.5 px-4 py-3.5">
            <div className="skeleton-block size-4 shrink-0 rounded-md" aria-hidden />
            <div className="min-w-0 flex-1 space-y-2">
              <div className="skeleton-block h-3.5" style={{ width }} aria-hidden />
              <div className="skeleton-block h-2.5 w-40" aria-hidden />
            </div>
          </div>
        ))}
      </Card>
    );
  } else if (secrets.length === 0) {
    content = unavailable ? null : (
      <EmptyState
        icon={KeyRound}
        title="No keys yet"
        description="Add one, or wait until an agent asks for it in the chat. Either way it is kept here, encrypted with your Keychain."
      />
    );
  } else {
    content = (
      <Card>
        {secrets.map((secret) => (
          <SecretRow
            key={secret.id}
            secret={secret}
            checking={checkAction.busy === secret.id}
            checkError={lastChecked === secret.id ? checkAction.error : null}
            onCheck={
              CHECKABLE.has(secret.service)
                ? () => {
                    check(secret);
                  }
                : undefined
            }
            onEdit={(kind) => {
              setEditing({ kind, secret });
            }}
            onDisconnect={(origin) => {
              void checkAction.run(secret.id, () => {
                setLastChecked(secret.id);
                return vault?.disconnect({ id: secret.id, origin });
              });
            }}
          />
        ))}
      </Card>
    );
  }

  return (
    <div>
      <PageHeader
        title="Passwords & keys"
        description="What agents can use on your behalf. They ask you first, unless you say otherwise."
      />

      <SectionHeader
        title={
          <>
            Keys
            {failing ? <span className="text-danger"> · {failing} not working</span> : null}
          </>
        }
        description="API keys and tokens for the tools agents set up and run. Agents ask you first and don’t see the value."
        action={
          !unavailable && (
            <Button
              size="sm"
              onClick={() => {
                setEditing({ kind: 'add' });
              }}
            >
              Add key
            </Button>
          )
        }
      />

      {unavailable && (
        <div className="mb-4 flex items-start gap-2 rounded-lg bg-warning-soft px-3 py-2.5 text-body text-primary">
          <CircleAlert className="mt-0.5 size-icon-md shrink-0 text-warning" aria-hidden />
          <span className="text-pretty">{unavailable}</span>
        </div>
      )}

      {content}

      <BrowserSignInsSettings />
      <OutsideAgentsSettings />

      <AnimatePresence>
        {editing?.kind === 'add' && (
          <AddSecretDialog onClose={close} onAdd={(secret) => vault?.add(secret)} />
        )}
        {editing?.kind === 'replace' && (
          <ReplaceSecretDialog
            secret={editing.secret}
            onClose={close}
            onReplace={(value) => vault?.replace({ id: editing.secret.id, value })}
          />
        )}
        {editing?.kind === 'rename' && (
          <RenameSecretDialog
            secret={editing.secret}
            onClose={close}
            onRename={(label) => vault?.rename({ id: editing.secret.id, label })}
          />
        )}
        {editing?.kind === 'delete' && (
          <DeleteSecretDialog
            secret={editing.secret}
            onClose={close}
            onDelete={() => vault?.remove({ id: editing.secret.id })}
          />
        )}
      </AnimatePresence>
    </div>
  );
}

function SecretRow({
  secret,
  checking,
  checkError,
  onCheck,
  onEdit,
  onDisconnect,
}: {
  secret: SecretSummary;
  checking: boolean;
  checkError: string | null;
  onCheck: (() => void) | undefined;
  onEdit: (kind: 'replace' | 'rename' | 'delete') => void;
  onDisconnect: (origin: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const moreRef = useRef<HTMLButtonElement>(null);
  const status = SECRET_STATUS[secret.status];
  const now = Date.now();
  const details = [
    secret.name,
    secret.service === 'other' ? undefined : SECRET_SERVICE_NAME[secret.service],
    secret.usedWith.length > 0 && `works with ${listed(secret.usedWith.map(hostOf))}`,
    secret.lastUsedAt ? usedAgo(formatRelativeTime(secret.lastUsedAt, now)) : 'never used',
    secret.expiresAt && secret.status !== 'expired'
      ? `expires ${new Date(secret.expiresAt).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}`
      : undefined,
  ].filter(Boolean);

  return (
    <div className="flex items-center gap-2.5 px-4 py-3.5">
      <KeyRound className="size-icon-md shrink-0 text-secondary" aria-hidden />
      <div className="min-w-0 flex-1">
        <div className="truncate text-body-strong text-primary">{secret.label}</div>
        <div className="mt-0.5 truncate text-caption tabular-nums text-muted">
          {details.join(' · ')}
        </div>
        {checkError && (
          <div role="alert" className="mt-0.5 text-caption text-danger">
            {checkError}
          </div>
        )}
      </div>
      {/* Of a key DROIDEX cannot check, "Not checked" would read as a problem. */}
      {onCheck && (
        <StatusText tone={checking ? 'neutral' : status.tone}>
          {checking ? 'Checking…' : status.label}
        </StatusText>
      )}
      <Button
        ref={moreRef}
        variant="ghost"
        size="sm"
        icon={Ellipsis}
        aria-label={`More for ${secret.label}`}
        aria-expanded={open}
        onClick={() => {
          setOpen((current) => !current);
        }}
      />
      <Menu
        open={open}
        onClose={() => {
          setOpen(false);
        }}
        anchorRef={moreRef}
        label={secret.label}
      >
        {onCheck && (
          <Menu.Item disabled={checking} onSelect={onCheck}>
            Check now
          </Menu.Item>
        )}
        <Menu.Item
          onSelect={() => {
            onEdit('replace');
          }}
        >
          Replace value
        </Menu.Item>
        <Menu.Item
          onSelect={() => {
            onEdit('rename');
          }}
        >
          Rename
        </Menu.Item>
        {secret.usedWith.map((origin) => (
          <Menu.Item
            key={origin}
            onSelect={() => {
              onDisconnect(origin);
            }}
          >
            Stop use with {hostOf(origin)}
          </Menu.Item>
        ))}
        <Menu.Divider />
        <Menu.Item
          danger
          onSelect={() => {
            onEdit('delete');
          }}
        >
          Delete
        </Menu.Item>
      </Menu>
    </div>
  );
}

function hostOf(origin: string): string {
  return new URL(origin).host;
}

function usedAgo(relative: string): string {
  return relative === 'now' ? 'used just now' : `used ${relative} ago`;
}
