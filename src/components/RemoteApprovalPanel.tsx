import { useEffect, useRef } from 'react';
import { Laptop, Phone, Tablet, type IconComponent } from '@droidex/icons';
import type { RemoteState } from '../../packages/remote/src/desktop';
import { useRemoteAccess } from '../features/remote/useRemoteAccess';
import {
  dismissRemoteApproval,
  remoteApprovalView,
  useRemoteApprovalDismissed,
  type RemoteApprovalDevice,
} from '../lib/remoteApprovalUi';
import { thisComputer } from '../lib/thisComputer';
import { toast } from '../lib/toast';
import { Button } from './ui/Button';
import { Dialog, DialogActions, DialogBody, DialogTitle } from './ui/Dialog';

const DEVICE_ICON: Record<RemoteApprovalDevice, IconComponent> = {
  phone: Phone,
  tablet: Tablet,
  computer: Laptop,
};

function firstPending(state: RemoteState | null) {
  return state?.pending.find((request) => request.expiresAt > Date.now()) ?? null;
}

// A pairing approval is a blocking security decision, so it is modal: a
// centred dialog on laptop, a bottom sheet on phone. Closing it without a
// decision is not a denial; the request stays pending and the Devices card
// offers it again.
export function RemoteApprovalPanel() {
  const { state, run } = useRemoteAccess();
  const isDismissed = useRemoteApprovalDismissed();
  const request = firstPending(state);
  const shown = request !== null && !isDismissed(request.id) ? request : null;
  const busyRef = useRef(false);

  useEffect(() => {
    if (!shown) busyRef.current = false;
  }, [shown]);

  if (!shown) return null;

  const decide = async (approved: boolean) => {
    if (busyRef.current) return;
    busyRef.current = true;
    const api = window.droidex;
    if (!api) return;
    const ok = await run(() => api.decideRemoteRequest(shown.id, approved));
    busyRef.current = false;
    if (!ok) toast.error('Could not send the decision. The request may have expired.');
  };

  const close = () => {
    dismissRemoteApproval(shown.id);
  };

  const view = remoteApprovalView(shown);
  const DeviceIcon = DEVICE_ICON[view.device];

  return (
    <Dialog role="alertdialog" size="confirm" onClose={close}>
      <DialogTitle className="flex items-center gap-2">
        <DeviceIcon className="size-icon-md shrink-0 text-muted" aria-hidden="true" />
        Allow this device?
      </DialogTitle>
      <DialogBody className="flex flex-col gap-4 pt-4">
        <dl className="flex flex-col gap-2 rounded-lg bg-elevated p-4">
          {[{ label: 'Device', value: view.name }, ...view.facts].map((fact) => (
            <div key={fact.label} className="flex gap-3 text-body">
              <dt className="w-24 shrink-0 text-muted">{fact.label}</dt>
              <dd className="min-w-0 break-words tabular-nums text-primary">{fact.value}</dd>
            </div>
          ))}
        </dl>
        <p className="text-body text-secondary">
          Once allowed, it can read your chats and run work on {thisComputer()}. Only allow a device
          you are holding.
        </p>
      </DialogBody>
      <DialogActions>
        <Button
          variant="secondary"
          onClick={() => {
            void decide(false);
          }}
        >
          Deny
        </Button>
        <Button
          variant="primary"
          data-primary
          onClick={() => {
            void decide(true);
          }}
        >
          Allow
        </Button>
      </DialogActions>
    </Dialog>
  );
}
