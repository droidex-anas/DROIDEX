import { useState } from 'react';
import type { RemoteState } from '../../packages/remote/src/desktop';
import type { RunRemote } from '../features/remote/useRemoteAccess';
import { SettingRow } from './settingsKit';
import { Button } from './ui/Button';
import { Card } from './ui/Card';
import { Dialog, DialogActions, DialogBody, DialogTitle } from './ui/Dialog';
import { Field, Input } from './ui/Field';
import { SectionHeader } from './ui/SectionHeader';

// The effective addresses the host reports are the official service unless a
// self-hoster replaced them; empty is the never-configured initial state.
const OFFICIAL_RELAY_URL = 'wss://droidex-relay.mdanas7869292.workers.dev';
const OFFICIAL_CLIENT_URL = 'https://droidex.vercel.app';

function relayCaption(state: RemoteState): string {
  const custom =
    (state.relayUrl !== '' && state.relayUrl !== OFFICIAL_RELAY_URL) ||
    (state.clientUrl !== '' && state.clientUrl !== OFFICIAL_CLIENT_URL);
  if (!custom) return 'Official · droidex.vercel.app';
  const host = (url: string) => {
    try {
      return new URL(url).host;
    } catch {
      return url;
    }
  };
  return `Self-hosted · ${host(state.clientUrl || state.relayUrl)}`;
}

export function RelaySection({
  state,
  busy,
  run,
}: {
  state: RemoteState;
  busy: boolean;
  run: RunRemote;
}) {
  const [editing, setEditing] = useState(false);
  return (
    <section className="flex flex-col gap-3">
      <SectionHeader title="Relay" />
      <Card>
        <SettingRow label="Relay" description={relayCaption(state)}>
          <Button
            onClick={() => {
              setEditing(true);
            }}
          >
            Change…
          </Button>
        </SettingRow>
      </Card>
      {editing && (
        <RelayDialog
          state={state}
          busy={busy}
          run={run}
          onClose={() => {
            setEditing(false);
          }}
        />
      )}
    </section>
  );
}

function validateAddresses(relayUrl: string, clientUrl: string): string | null {
  if (!relayUrl && !clientUrl) return null;
  if (!relayUrl || !clientUrl) return 'Set both relay and client URLs, or leave both empty.';
  try {
    new URL(relayUrl);
    new URL(clientUrl);
  } catch {
    return 'Enter valid URLs.';
  }
  return null;
}

// Self-hosting: the relay and client pair replaces the official service.
// Empty means official, so the two stay both set or both empty.
function RelayDialog({
  state,
  busy,
  run,
  onClose,
}: {
  state: RemoteState;
  busy: boolean;
  run: RunRemote;
  onClose: () => void;
}) {
  const [relay, setRelay] = useState(state.relayUrl);
  const [client, setClient] = useState(state.clientUrl);
  const [error, setError] = useState('');
  const dirty = relay.trim() !== state.relayUrl || client.trim() !== state.clientUrl;

  const save = async () => {
    const problem = validateAddresses(relay.trim(), client.trim());
    if (problem) {
      setError(problem);
      return;
    }
    const api = window.droidex;
    if (!api) return;
    const saved = await run(() =>
      api.configureRemote({ relayUrl: relay.trim(), clientUrl: client.trim() }),
    );
    if (saved) onClose();
    else setError('Could not save. Check the addresses and try again.');
  };

  return (
    <Dialog
      size="form"
      onClose={onClose}
      dismissible={!busy}
      aria-describedby="remote-relay-description"
    >
      <DialogTitle>Relay</DialogTitle>
      <DialogBody>
        <p id="remote-relay-description" className="text-body text-secondary">
          Self-host only if you run your own relay. Changing it creates a new identity: devices pair
          again.
        </p>
        <form
          className="mt-4 flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          <Field
            label="Relay service URL"
            hint="The WebSocket relay, e.g. wss://relay.example.com."
          >
            <Input
              value={relay}
              placeholder="wss://…"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              onChange={(event) => {
                setRelay(event.target.value);
                setError('');
              }}
            />
          </Field>
          <Field label="Web client URL" hint="Where the browser app is hosted.">
            <Input
              value={client}
              placeholder="https://…"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              onChange={(event) => {
                setClient(event.target.value);
                setError('');
              }}
            />
          </Field>
          {error !== '' && (
            <p role="alert" className="text-caption text-danger">
              {error}
            </p>
          )}
        </form>
      </DialogBody>
      <DialogActions>
        <Button variant="ghost" disabled={busy} onClick={onClose}>
          Cancel
        </Button>
        <Button
          variant="primary"
          data-primary
          loading={busy}
          disabled={busy || !dirty}
          onClick={() => {
            void save();
          }}
        >
          Save
        </Button>
      </DialogActions>
    </Dialog>
  );
}
