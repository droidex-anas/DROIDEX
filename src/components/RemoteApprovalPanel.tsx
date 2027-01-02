import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { Laptop, Phone, Tablet, type IconComponent } from '@droidex/icons';
import type { YourPcs } from '@droidex/protocol/wire';
import type { RemoteState } from '../../packages/remote/src/desktop';
import { useRemoteAccess } from '../features/remote/useRemoteAccess';
import type { WaitingPc } from '../features/your-pcs/yourPcs';
import { desktopApi } from '../lib/desktop';
import { named } from '../lib/lazyNamed';
import {
  dismissRemoteApproval,
  remoteApprovalView,
  usePcApprovalsHeld,
  useRemoteApprovalDismissed,
  type RemoteApprovalDevice,
} from '../lib/remoteApprovalUi';
import { thisComputer } from '../lib/thisComputer';
import { toast } from '../lib/toast';
import { Button } from './ui/Button';
import { Dialog, DialogActions, DialogBody, DialogTitle } from './ui/Dialog';

const AddPcDialog = lazy(named(() => import('../features/your-pcs/AddPcDialog'), 'AddPcDialog'));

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
// offers it again. A linked computer that waits is asked about the same way, one
// question after the other: the one on screen stays until it is closed.
export function RemoteApprovalPanel() {
  const { state, run } = useRemoteAccess();
  const isDismissed = useRemoteApprovalDismissed();
  const request = firstPending(state);
  const shown = request !== null && !isDismissed(request.id) ? request : null;
  const busyRef = useRef(false);
  // Only what the engine tells by itself: asking it would make it call every linked PC.
  const [links, setLinks] = useState<YourPcs | null>(null);
  useEffect(() => desktopApi()?.yourPcs?.onChanged(setLinks), []);
  const isPcHeld = usePcApprovalsHeld();
  const [pc, setPc] = useState<WaitingPc | null>(null);
  const nextPc = links?.waiting.find(({ id }) => !isDismissed(id));
  if (nextPc && !pc && !shown && !isPcHeld) setPc(nextPc);

  useEffect(() => {
    if (!shown) busyRef.current = false;
  }, [shown]);

  if (links && pc)
    return (
      <Suspense fallback={null}>
        <AddPcDialog
          state={links}
          allow={pc}
          onClose={() => {
            setPc(null);
          }}
        />
      </Suspense>
    );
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
