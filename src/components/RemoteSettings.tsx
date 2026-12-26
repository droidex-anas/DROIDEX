import { AnimatePresence } from 'framer-motion';
import { useRef, useState } from 'react';
import { ShieldCheck } from '@droidex/icons';
import type { ReactNode } from 'react';
import type { RemoteDevice, RemoteState, TrustDays } from '../../packages/remote/src/desktop';
import { useRemoteAccess } from '../features/remote/useRemoteAccess';
import { RemoteOnboarding } from './RemoteOnboarding';
import { RemotePairingCode } from './RemotePairing';
import { SettingRow } from './settingsKit';
import { Select } from './ui/Select';
import { Switch } from './Switch';
import { StatusText } from './ui/StatusText';
import { Button } from './ui/Button';
import { cn } from './ui/cn';
import { Dialog, DialogActions, DialogTitle } from './ui/Dialog';
import { PageHeader } from './ui/Page';
import { Card } from './ui/Card';
import { SectionHeader } from './ui/SectionHeader';

const DAY_MS = 86_400_000;
const TRUST_OPTIONS: { value: TrustDays; label: string }[] = [
  { value: 0, label: 'Ask every time' },
  { value: 1, label: '1 day' },
  { value: 7, label: '7 days' },
  { value: 30, label: '30 days' },
];

type Run = (action: () => Promise<RemoteState>) => Promise<boolean>;

// Off and connected need no word: the switch and the line under it say so.
const STATUS_WORD: Partial<Record<RemoteState['status'], ReactNode>> = {
  connecting: <StatusText>Connecting</StatusText>,
  error: <StatusText tone="danger">Can’t reach relay</StatusText>,
};

function connectionDetail(state: RemoteState) {
  if (state.status === 'connected')
    return `Paired devices reach @${state.profile.username}, end-to-end encrypted.`;
  if (state.status === 'connecting') return 'Reaching the relay…';
  if (state.status === 'error') return state.error ?? 'Retrying the relay connection.';
  return 'Paired devices can’t reach this laptop.';
}

export function RemoteSettings({ claimUsername = false }: { claimUsername?: boolean }) {
  const { state, error, busy, run, setError } = useRemoteAccess();
  return (
    <div>
      <PageHeader
        title="Remote"
        description="Use DROIDEX on this laptop from your phone, tablet or another computer."
      />
      {!state ? (
        <p className="text-body text-muted" role={error ? 'alert' : 'status'}>
          {error || 'Loading Remote…'}
        </p>
      ) : state.devices.length === 0 && state.temporaryDevices.length === 0 ? (
        <RemoteOnboarding
          state={state}
          busy={busy}
          error={error}
          run={run}
          setError={setError}
          startAtUsername={claimUsername}
        />
      ) : (
        <RemoteManagement state={state} busy={busy} error={error} run={run} setError={setError} />
      )}
    </div>
  );
}

function RemoteManagement({
  state,
  busy,
  error,
  run,
  setError,
}: {
  state: RemoteState;
  busy: boolean;
  error: string;
  run: Run;
  setError: (message: string) => void;
}) {
  const api = window.droidex;
  if (!api) return null;
  return (
    <>
      <Card className="mb-8">
        <SettingRow
          label={
            <span className="flex items-center gap-2">
              Remote access
              {STATUS_WORD[state.status]}
            </span>
          }
          description={connectionDetail(state)}
        >
          <Switch
            label="Remote access"
            checked={state.enabled}
            disabled={busy}
            onChange={(enabled) => {
              void run(() => api.configureRemote({ enabled }));
            }}
          />
        </SettingRow>
      </Card>
      {error && (
        <p role="alert" className="-mt-6 mb-8 px-4 text-body text-danger">
          {error}
        </p>
      )}

      <SectionHeader title="Trusted devices" />
      <Card className="mb-8">
        {state.devices.map((device) => (
          <DeviceRow
            key={device.id}
            device={device}
            description={
              <span className="tabular-nums">
                {lastSeenLabel(device.lastSeenAt)} · {expiryLabel(device.expiresAt)}
              </span>
            }
            action="Revoke"
            busy={busy}
            remove={() => {
              void run(() => api.revokeRemoteDevice(device.id));
            }}
          />
        ))}
        {state.temporaryDevices.map((device) => (
          <DeviceRow
            key={device.id}
            device={device}
            description="Connected now · This connection only"
            action="Disconnect"
            busy={busy}
            remove={() => {
              void run(() => api.revokeRemoteDevice(device.id));
            }}
          />
        ))}
        <AddDevice pairingUrl={state.enabled ? state.pairingUrl : undefined} setError={setError} />
      </Card>

      <SectionHeader title="Security" />
      <Card className="mb-8">
        <SettingRow label="Trust new devices for" description="Existing devices keep their expiry.">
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
        <SettingRow
          label="Keep laptop awake"
          description="While Remote is on. Closing the lid may still sleep it."
        >
          <Switch
            label="Keep laptop awake"
            checked={state.keepAwake}
            disabled={busy}
            onChange={(keepAwake) => {
              void run(() => api.configureRemote({ keepAwake }));
            }}
          />
        </SettingRow>
        <ResetPairing
          busy={busy}
          error={error}
          setError={setError}
          reset={() => run(() => api.resetRemotePairing())}
        />
      </Card>

      <p className="flex gap-2 px-4 text-caption text-muted">
        <ShieldCheck className="mt-0.5 size-icon-sm shrink-0" aria-hidden="true" />
        New devices need this laptop’s approval. A paired browser runs the full app, so pair only
        devices you trust. The laptop must be on, awake and running DROIDEX.
      </p>
    </>
  );
}

function expiryLabel(expiresAt: number) {
  const days = Math.ceil((expiresAt - Date.now()) / DAY_MS);
  if (days <= 0) return 'Expired';
  if (days === 1) return 'Expires tomorrow';
  if (days <= 14) return `Expires in ${String(days)} days`;
  return `Expires ${new Date(expiresAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}`;
}

function lastSeenLabel(lastSeenAt: number) {
  if (!lastSeenAt) return 'Not seen yet';
  return `Seen ${new Date(lastSeenAt).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  })}`;
}

function DeviceRow({
  device,
  description,
  action,
  busy,
  remove,
}: {
  device: RemoteDevice;
  description: ReactNode;
  action: 'Revoke' | 'Disconnect';
  busy: boolean;
  remove: () => void;
}) {
  return (
    <SettingRow label={device.name} description={description}>
      <Button
        variant="ghost"
        disabled={busy}
        aria-label={`${action} ${device.name}`}
        onClick={remove}
      >
        {action}
      </Button>
    </SettingRow>
  );
}

function AddDevice({
  pairingUrl,
  setError,
}: {
  pairingUrl: string | undefined;
  setError: (message: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const showing = open && pairingUrl !== undefined;
  return (
    <>
      <SettingRow
        label="Add a device"
        description={
          pairingUrl
            ? 'Show a pairing code for your phone or another computer.'
            : 'Turn Remote on to pair another device.'
        }
      >
        <Button
          disabled={!pairingUrl}
          aria-expanded={showing}
          aria-controls="remote-add-device"
          onClick={() => {
            setOpen(!open);
          }}
        >
          {showing ? 'Done' : 'Show code'}
        </Button>
      </SettingRow>
      <div id="remote-add-device" className="expand-rows" data-open={showing || undefined}>
        <div
          inert={!showing}
          className={cn(
            'min-h-0 overflow-hidden transition-opacity duration-150 ease-out',
            !showing && 'opacity-0',
          )}
        >
          <div className="px-4 pb-4 pt-1">
            {pairingUrl && (
              <RemotePairingCode key={pairingUrl} url={pairingUrl} setError={setError} />
            )}
          </div>
        </div>
      </div>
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
        description="Revokes every device and replaces the authenticator."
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
      <AnimatePresence>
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
              Remote turns off, every device is revoked and you link a new authenticator. Your
              username and shared profile links keep working.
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
                Reset all devices
              </Button>
            </DialogActions>
          </Dialog>
        )}
      </AnimatePresence>
    </>
  );
}
