import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { RemoteState, TrustDays } from '../../packages/remote/src/desktop';
import { CheckSwap } from '../features/remote/CheckSwap';
import type { RunRemote } from '../features/remote/useRemoteAccess';
import {
  remoteApprovalView,
  reviewRemoteApproval,
  useRemoteApprovalDismissed,
} from '../lib/remoteApprovalUi';
import { PairingCodeDialog } from './RemotePairing';
import { SettingRow } from './settingsKit';
import { Switch } from './Switch';
import { Button } from './ui/Button';
import { Card } from './ui/Card';
import { Dialog, DialogActions, DialogTitle } from './ui/Dialog';
import { SectionHeader } from './ui/SectionHeader';
import { Select } from './ui/Select';
import { StatusText } from './ui/StatusText';

const DAY_MS = 86_400_000;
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
  return 'Paired devices can’t reach this laptop.';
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
  const seen = new Date(lastSeenAt);
  const today = new Date();
  const sameDay =
    seen.getFullYear() === today.getFullYear() &&
    seen.getMonth() === today.getMonth() &&
    seen.getDate() === today.getDate();
  if (sameDay) {
    return `Seen ${seen.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}`;
  }
  return `Seen ${seen.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}`;
}

// A device row keeps its action on the row's line at every width: the name and
// meta truncate instead of dropping the button below.
function DeviceRow({
  name,
  description,
  children,
}: {
  name: string;
  description: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="flex items-center gap-3 px-4 py-3.5">
      <div className="min-w-0 flex-1">
        <div className="truncate text-body text-primary">{name}</div>
        <div className="mt-0.5 truncate text-caption text-muted">{description}</div>
      </div>
      {children}
    </div>
  );
}

export function RemoteManagement({
  state,
  busy,
  error,
  run,
  setError,
  arriving,
  onArrived,
}: {
  state: RemoteState;
  busy: boolean;
  error: string;
  run: RunRemote;
  setError: (message: string) => void;
  /** Setup just switched Remote on: the status confirms once it is live. */
  arriving: boolean;
  onArrived: () => void;
}) {
  const api = window.droidex;
  const status = STATUS[state.status];
  const isDismissed = useRemoteApprovalDismissed();
  const [landed, setLanded] = useState(false);
  const landing = arriving && state.status === 'connected';
  useEffect(() => {
    if (!landing) return;
    setLanded(true);
    const timer = window.setTimeout(() => {
      setLanded(false);
      onArrived();
    }, 1200);
    return () => {
      window.clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per arrival: onArrived ends it
  }, [landing]);
  if (!api) return null;
  const pending = state.pending.filter((request) => request.expiresAt > Date.now());
  return (
    <>
      <section className="flex flex-col gap-3">
        {error !== '' && (
          <p role="alert" className="text-caption text-danger">
            {error}
          </p>
        )}
        <Card>
          <SettingRow switchControl label="Remote access" description={connectionDetail(state)}>
            <CheckSwap swapped={landed} checkClassName="size-icon-md text-success">
              <StatusText tone={status.tone}>{status.label}</StatusText>
            </CheckSwap>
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
      </section>

      <section className="flex flex-col gap-3">
        <SectionHeader title="Devices" />
        <Card>
          {pending.map((request) => (
            <DeviceRow
              key={request.id}
              name={remoteApprovalView(request).name}
              description={<span className="text-warning">Waiting for you to allow it</span>}
            >
              <Button
                onClick={() => {
                  reviewRemoteApproval(request.id);
                }}
              >
                Review
              </Button>
            </DeviceRow>
          ))}
          {state.devices.map((device) => (
            <DeviceRow
              key={device.id}
              name={device.name}
              description={
                <span className="tabular-nums">
                  {lastSeenLabel(device.lastSeenAt)} · {expiryLabel(device.expiresAt)}
                </span>
              }
            >
              <Button
                variant="ghost"
                disabled={busy}
                aria-label={`Revoke ${device.name}`}
                onClick={() => {
                  void run(() => api.revokeRemoteDevice(device.id));
                }}
              >
                Revoke
              </Button>
            </DeviceRow>
          ))}
          {state.temporaryDevices.map((device) => (
            <DeviceRow
              key={device.id}
              name={device.name}
              description="Connected now · This connection only"
            >
              <Button
                variant="ghost"
                disabled={busy}
                aria-label={`Disconnect ${device.name}`}
                onClick={() => {
                  void run(() => api.revokeRemoteDevice(device.id));
                }}
              >
                Disconnect
              </Button>
            </DeviceRow>
          ))}
          <AddDevice
            pairingUrl={state.enabled ? state.pairingUrl : undefined}
            approving={pending.some((request) => !isDismissed(request.id))}
            setError={setError}
          />
        </Card>
      </section>

      <section className="flex flex-col gap-3">
        <SectionHeader title="Security" />
        <Card>
          <SettingRow
            label="Trust new devices for"
            description="Existing devices keep their expiry."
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
          <SettingRow
            switchControl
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
          <ResetPairing busy={busy} reset={() => run(() => api.resetRemotePairing())} />
        </Card>
      </section>
    </>
  );
}

function AddDevice({
  pairingUrl,
  approving,
  setError,
}: {
  pairingUrl: string | undefined;
  /** A device is asking to pair: its approval dialog takes the pairing code's place. */
  approving: boolean;
  setError: (message: string) => void;
}) {
  const [showing, setShowing] = useState(false);
  if (showing && approving) setShowing(false);
  return (
    <>
      <DeviceRow
        name="Add a device"
        description={
          pairingUrl
            ? 'Pair a phone, tablet or another computer.'
            : 'Turn Remote on to pair another device.'
        }
      >
        <Button
          disabled={!pairingUrl}
          onClick={() => {
            setShowing(true);
          }}
        >
          Pair…
        </Button>
      </DeviceRow>
      {showing && pairingUrl && (
        <PairingCodeDialog
          pairingUrl={pairingUrl}
          setError={setError}
          onClose={() => {
            setShowing(false);
          }}
        />
      )}
    </>
  );
}

function ResetPairing({ busy, reset }: { busy: boolean; reset: () => Promise<boolean> }) {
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
            Remote turns off, every device is revoked and you link a new authenticator. Your
            username and shared profile links keep working.
          </p>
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
    </>
  );
}
