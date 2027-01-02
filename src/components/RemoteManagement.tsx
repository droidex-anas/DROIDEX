import { useRef, useState } from 'react';
import type { RemoteState, TrustDays } from '../../packages/remote/src/desktop';
import type { RunRemote } from '../features/remote/useRemoteAccess';
import { thisComputer } from '../lib/thisComputer';
import { RelayRow } from './RemoteRelay';
import { SettingFold, SettingRow } from './settingsKit';
import { Switch } from './Switch';
import { Button } from './ui/Button';
import { Card } from './ui/Card';
import { Dialog, DialogActions, DialogTitle } from './ui/Dialog';
import { Select } from './ui/Select';
import { StatusText } from './ui/StatusText';

const TRUST_OPTIONS: { value: TrustDays; label: string }[] = [
  { value: 0, label: 'Ask every time' },
  { value: 1, label: '1 day' },
  { value: 7, label: '7 days' },
  { value: 30, label: '30 days' },
];

const STATUS: Record<RemoteState['status'], { tone?: 'danger'; label: string }> = {
  connected: { label: 'On' },
  connecting: { label: 'Connecting' },
  error: { tone: 'danger', label: 'Can’t connect' },
  off: { label: 'Off' },
};

function connectionDetail(state: RemoteState) {
  if (state.status === 'connected') return `@${state.profile.username} · end-to-end encrypted`;
  if (state.status === 'connecting') return 'Reaching the relay…';
  if (state.status === 'error') return state.error ?? 'Retrying the relay connection.';
  return `Phones and browsers can’t reach ${thisComputer()}.`;
}

export function RemoteManagement({
  state,
  busy,
  error,
  run,
  setError,
}: {
  state: RemoteState;
  busy: boolean;
  error: string;
  run: RunRemote;
  setError: (message: string) => void;
}) {
  const api = window.droidex;
  const status = STATUS[state.status];
  const [showsAdvanced, setShowsAdvanced] = useState(false);
  if (!api) return null;
  const keepAwake = `Keep ${thisComputer()} awake`;
  return (
    <>
      {error !== '' && (
        <p role="alert" className="text-caption text-danger">
          {error}
        </p>
      )}
      <Card>
        <SettingRow switchControl label="Remote access" description={connectionDetail(state)}>
          <StatusText tone={status.tone}>{status.label}</StatusText>
          <Switch
            label="Remote access"
            checked={state.enabled}
            disabled={busy}
            onChange={(enabled) => {
              void run(() => api.configureRemote({ enabled }));
            }}
          />
        </SettingRow>
        <SettingRow
          switchControl
          label={keepAwake}
          description="While Remote access is on. Closing the lid may still sleep it."
        >
          <Switch
            label={keepAwake}
            checked={state.keepAwake}
            disabled={busy}
            onChange={(keepAwake) => {
              void run(() => api.configureRemote({ keepAwake }));
            }}
          />
        </SettingRow>
        <SettingFold
          label="Advanced"
          open={showsAdvanced}
          onToggle={() => {
            setShowsAdvanced(!showsAdvanced);
          }}
        >
          <SettingRow
            label="Trust devices for"
            description="Counts from the last visit. After that, a device needs a new code."
          >
            <Select
              label="Device trust duration"
              value={String(state.trustDays)}
              options={TRUST_OPTIONS.map((option) => ({
                value: String(option.value),
                label: option.label,
              }))}
              onChange={(value) => {
                const choice = TRUST_OPTIONS.find((option) => String(option.value) === value);
                if (choice) void run(() => api.configureRemote({ trustDays: choice.value }));
              }}
            />
          </SettingRow>
          <RelayRow state={state} busy={busy} run={run} />
          <ResetPairing
            busy={busy}
            error={error}
            setError={setError}
            reset={() => run(() => api.resetRemotePairing())}
          />
        </SettingFold>
      </Card>
    </>
  );
}

function ResetPairing({
  busy,
  error,
  setError,
  reset,
}: {
  busy: boolean;
  error: string;
  setError: (message: string) => void;
  reset: () => Promise<boolean>;
}) {
  const [confirming, setConfirming] = useState(false);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const close = () => {
    setConfirming(false);
  };
  return (
    <>
      <SettingRow
        label="Reset pairing"
        description="Removes every phone and browser and replaces the authenticator. Linked computers stay."
      >
        <Button
          variant="danger"
          onClick={() => {
            setError('');
            setConfirming(true);
          }}
        >
          Reset…
        </Button>
      </SettingRow>
      {confirming && (
        <Dialog
          role="alertdialog"
          onClose={close}
          dismissible={!busy}
          initialFocusRef={cancelRef}
          aria-describedby="remote-reset-description"
        >
          <DialogTitle>Reset Remote pairing?</DialogTitle>
          <p id="remote-reset-description" className="mt-3 text-body text-secondary">
            Remote turns off, every phone and browser is removed and you link a new authenticator.
            Your username and shared profile links keep working.
          </p>
          {error && (
            <p role="alert" className="mt-3 text-label text-danger">
              {error}
            </p>
          )}
          <DialogActions>
            <Button ref={cancelRef} variant="ghost" disabled={busy} onClick={close}>
              Cancel
            </Button>
            <Button
              variant="danger"
              loading={busy}
              disabled={busy}
              onClick={() => {
                void reset().then((saved) => {
                  if (saved) close();
                });
              }}
            >
              Reset pairing
            </Button>
          </DialogActions>
        </Dialog>
      )}
    </>
  );
}
