import type { ReactNode } from 'react';
import { AnimatePresence } from 'framer-motion';
import type { RemotePending } from '../../../packages/remote/src/desktop';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { FoldingRow } from '../../components/ui/FoldingRow';
import { desktopApi } from '../../lib/desktop';
import {
  deviceKind,
  remoteApprovalView,
  reviewRemoteApproval,
  type RemoteApprovalDevice,
} from '../../lib/remoteApprovalUi';
import { thisComputer } from '../../lib/thisComputer';
import type { useRemoteAccess } from '../remote/useRemoteAccess';
import { RemovedElsewhere } from '../your-pcs/LinkTrouble';
import { PcRows } from '../your-pcs/PcRows';
import type { usePcRows } from '../your-pcs/yourPcs';
import { DeviceTile, type TileDevice } from './DeviceTile';

const DAY_MS = 86_400_000;
const SOON_DAYS = 14;
/** What was paired by its link is a browser, also on a computer: a linked computer has its own picture. */
const TILE: Record<RemoteApprovalDevice, TileDevice> = {
  phone: 'phone',
  tablet: 'tablet',
  computer: 'browser',
};

/** Said only once it is near: until then there is nothing to do about it. */
function expiryLabel(expiresAt: number) {
  const days = Math.ceil((expiresAt - Date.now()) / DAY_MS);
  if (days <= 0) return ' · Expired';
  if (days === 1) return ' · Expires tomorrow';
  return days <= SOON_DAYS ? ` · Expires in ${String(days)} days` : '';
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

export interface DevicesProps {
  remote: ReturnType<typeof useRemoteAccess>;
  pending: RemotePending[];
  list: ReturnType<typeof usePcRows>;
  /** Another computer took this one off its list. */
  isRemoved: boolean;
  /** Why the linked computers are not here, in their place. */
  trouble: ReactNode;
}

/** Everything that may control this computer, whichever way it was let in. */
export function Devices({
  remote: { state, busy, run },
  pending,
  list,
  isRemoved,
  trouble,
}: DevicesProps) {
  const api = desktopApi();
  const revoke = (id: string) => {
    if (api) void run(() => api.revokeRemoteDevice(id));
  };
  const devices = state?.devices ?? [];
  const temporaryDevices = state?.temporaryDevices ?? [];
  const computers = list.rows.filter(({ pc }) => pc.kind === 'computer');
  const isEmpty =
    !isRemoved &&
    !trouble &&
    [pending, devices, temporaryDevices, computers].every(({ length }) => length === 0);
  return (
    <Card>
      <AnimatePresence initial={false}>
        {pending.map((request) => {
          const { name, device } = remoteApprovalView(request);
          return (
            <DeviceRow
              key={request.id}
              device={TILE[device]}
              isOn={false}
              name={name}
              caption={
                <>
                  <span className="text-warning">Waiting for you.</span> It wants to control{' '}
                  {thisComputer()}.
                </>
              }
            >
              <Button
                aria-label={`Review ${name}`}
                onClick={() => {
                  reviewRemoteApproval(request.id);
                }}
              >
                Review
              </Button>
            </DeviceRow>
          );
        })}
        {isRemoved && (
          <FoldingRow key="removed">
            <RemovedElsewhere />
          </FoldingRow>
        )}
        {devices.map(({ id, name, lastSeenAt, expiresAt }) => (
          <DeviceRow
            key={id}
            device={TILE[deviceKind(name)]}
            name={name}
            caption={`${lastSeenLabel(lastSeenAt)}${expiryLabel(expiresAt)}`}
          >
            <Button
              variant="danger"
              disabled={busy}
              aria-label={`Remove ${name}`}
              onClick={() => {
                revoke(id);
              }}
            >
              Remove
            </Button>
          </DeviceRow>
        ))}
        {temporaryDevices.map(({ id, name }) => (
          <DeviceRow
            key={id}
            device={TILE[deviceKind(name)]}
            name={name}
            caption="Asks for a code again once closed"
          >
            <Button
              variant="danger"
              disabled={busy}
              aria-label={`Disconnect ${name}`}
              onClick={() => {
                revoke(id);
              }}
            >
              Disconnect
            </Button>
          </DeviceRow>
        ))}
        {trouble && <FoldingRow key="trouble">{trouble}</FoldingRow>}
      </AnimatePresence>
      <PcRows side="here" list={list} rows={computers} />
      {isEmpty && (
        <p className="px-4 py-3.5 text-body text-muted">
          No devices yet. Scan the code with your phone to add it.
        </p>
      )}
    </Card>
  );
}

// A device row keeps its action on the row's line at every width: the name and
// caption truncate instead of dropping the button below.
function DeviceRow({
  device,
  isOn,
  name,
  caption,
  children,
}: {
  device: TileDevice;
  isOn?: boolean;
  name: string;
  caption: ReactNode;
  children: ReactNode;
}) {
  return (
    <FoldingRow>
      <div className="flex items-center gap-4 px-4 py-3">
        <DeviceTile device={device} isOn={isOn} />
        <div className="min-w-0 flex-1">
          <p title={name} className="truncate text-body-strong text-primary">
            {name}
          </p>
          <p className="mt-0.5 truncate text-caption tabular-nums text-muted">{caption}</p>
        </div>
        {children}
      </div>
    </FoldingRow>
  );
}
