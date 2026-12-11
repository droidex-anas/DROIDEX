import { useState } from 'react';
import { Check, Copy } from '@droidex/icons';
import type { OutsideAgentSummary } from '@droidex/protocol';
import type { SecretResult } from '../../lib/desktopContract';
import { Button } from '../ui/Button';
import { Dialog, DialogActions, DialogBody, DialogTitle } from '../ui/Dialog';
import { Field, Input } from '../ui/Field';
import { useVaultAction } from './useVaultAction';

const SERVER_NAME = 'droidex-secrets';

/** What the user runs or pastes so the harness reaches DROIDEX with this client's token. */
function setupFor(harness: OutsideAgentSummary['harness'], url: string, token: string) {
  if (harness === 'claude') {
    return {
      where: 'Run this in your terminal:',
      text: `claude mcp add --scope user --transport http ${SERVER_NAME} ${url} --header "Authorization: Bearer ${token}"`,
      again: `Connecting again? Run claude mcp remove --scope user ${SERVER_NAME} first.`,
    };
  }
  return {
    where: 'Add this to ~/.codex/config.toml:',
    text: `[mcp_servers.${SERVER_NAME}]\nurl = "${url}"\nhttp_headers = { Authorization = "Bearer ${token}" }`,
    again: `Connecting again? Replace the ${SERVER_NAME} entry that is there.`,
  };
}

/** Shown once, right after connecting: the only time the token is on screen. */
export function ConnectAgentDialog({
  client,
  url,
  token,
  onClose,
}: {
  client: OutsideAgentSummary;
  url: string;
  token: string;
  onClose: () => void;
}) {
  const [copied, setCopied] = useState(false);
  const setup = setupFor(client.harness, url, token);
  const copy = async () => {
    await navigator.clipboard.writeText(setup.text);
    setCopied(true);
  };

  return (
    <Dialog onClose={onClose} size="content">
      <DialogTitle>Connect {client.name}</DialogTitle>
      <DialogBody>
        <p className="mb-3 text-body-lg text-secondary">{setup.where}</p>
        <div className="flex items-start gap-2 rounded-lg bg-bg/50 py-2.5 pl-3.5 pr-2">
          <code className="min-w-0 flex-1 break-all whitespace-pre-wrap font-mono text-code text-primary">
            {setup.text}
          </code>
          <Button
            variant="ghost"
            size="sm"
            icon={copied ? Check : Copy}
            aria-label={copied ? 'Copied' : 'Copy'}
            onClick={() => void copy()}
          />
        </div>
        <p className="mt-3 text-caption text-muted">
          DROIDEX shows this token only now. It lets {client.name} ask for secrets and runs; every
          run still waits for your OK here. {setup.again}
        </p>
      </DialogBody>
      <DialogActions>
        <Button variant="primary" onClick={onClose}>
          Done
        </Button>
      </DialogActions>
    </Dialog>
  );
}

export function RenameAgentDialog({
  client,
  onRename,
  onClose,
}: {
  client: OutsideAgentSummary;
  onRename: (name: string) => Promise<SecretResult> | undefined;
  onClose: () => void;
}) {
  const [name, setName] = useState(client.name);
  const { busy, error, setError, run } = useVaultAction();
  const trimmed = name.trim();
  const save = async () => {
    if (trimmed && (await run('save', () => onRename(trimmed)))) onClose();
  };

  return (
    <Dialog onClose={onClose} dismissible={busy === null}>
      <DialogTitle>Rename agent</DialogTitle>
      <DialogBody>
        <Field label="Name" error={error ?? undefined} hint="Cards from this agent use this name.">
          <Input
            value={name}
            maxLength={60}
            autoFocus
            disabled={busy !== null}
            onChange={(event) => {
              setName(event.target.value);
              setError(null);
            }}
            onKeyDown={(event) => {
              if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
              event.preventDefault();
              void save();
            }}
          />
        </Field>
      </DialogBody>
      <DialogActions>
        <Button variant="ghost" onClick={onClose} disabled={busy !== null}>
          Cancel
        </Button>
        <Button
          variant="primary"
          loading={busy !== null}
          disabled={!trimmed || trimmed === client.name}
          onClick={() => void save()}
        >
          Rename
        </Button>
      </DialogActions>
    </Dialog>
  );
}

export function DisconnectAgentDialog({
  client,
  onDisconnect,
  onClose,
}: {
  client: OutsideAgentSummary;
  onDisconnect: () => Promise<SecretResult> | undefined;
  onClose: () => void;
}) {
  const { busy, error, run } = useVaultAction();
  const disconnect = async () => {
    if (await run('save', onDisconnect)) onClose();
  };

  return (
    <Dialog role="alertdialog" onClose={onClose} dismissible={busy === null}>
      <DialogTitle>Disconnect {client.name}?</DialogTitle>
      <DialogBody>
        <p className="text-body-lg text-secondary">
          Its token stops working now, and anything it is waiting on or running is stopped. You can
          remove {SERVER_NAME} from its settings too.
        </p>
        {error && (
          <p className="mt-3 text-caption text-danger" role="alert">
            {error}
          </p>
        )}
      </DialogBody>
      <DialogActions>
        <Button variant="ghost" onClick={onClose} disabled={busy !== null}>
          Cancel
        </Button>
        <Button variant="danger" loading={busy !== null} onClick={() => void disconnect()}>
          Disconnect
        </Button>
      </DialogActions>
    </Dialog>
  );
}
