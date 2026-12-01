import { useCallback, useEffect, useRef, useState } from 'react';

// Serializes async UI actions. The `busy` state drives disabled/spinner UI,
// while the ref guards synchronously: state only updates on the next render,
// so a same-tick second trigger (e.g. Enter on an input that isn't disabled)
// would slip past a state-only check and launch a duplicate git operation.
export function useBusyAction() {
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const run = useCallback(async (fn: () => Promise<void>) => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    try {
      await fn();
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }, []);
  return { busy, run };
}

// For popover menus whose body unmounts on close: busy lives in the persistent
// parent so closing and reopening mid-action cannot start an overlapping git
// operation. Every close bumps the epoch, so an action completion may close
// the popover only when it stayed continuously open since the action started;
// a completion that settles across a close/reopen never dismisses the new menu.
export function usePopoverBusyAction(closePopover: () => void) {
  const { busy, run: serialize } = useBusyAction();
  const closePopoverRef = useRef(closePopover);
  useEffect(() => {
    closePopoverRef.current = closePopover;
  });
  const closeEpoch = useRef(0);
  const actionEpoch = useRef(0);

  const close = useCallback(() => {
    closeEpoch.current += 1;
    closePopoverRef.current();
  }, []);

  // The epoch is captured inside the serialized callback, not before it: a
  // duplicate call rejected by the busy guard must not overwrite the pending
  // action's epoch, or that action's completion would close a reopened menu.
  const run = useCallback(
    (fn: () => Promise<void>) =>
      serialize(async () => {
        actionEpoch.current = closeEpoch.current;
        await fn();
      }),
    [serialize],
  );

  const closeFromAction = useCallback(() => {
    if (closeEpoch.current === actionEpoch.current) close();
  }, [close]);

  return { busy, run, close, closeFromAction };
}
