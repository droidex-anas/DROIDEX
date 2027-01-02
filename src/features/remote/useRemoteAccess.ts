import { useEffect, useRef, useState } from 'react';
import type { RemoteState } from '../../../packages/remote/src/desktop';
import { ipcErrorMessage } from '../../lib/ipcError';

/**
 * Setup ends when the authenticator is linked and Remote has run: the page then owns
 * switching off, and the journey does not come back for someone who only turns it off
 * for a while.
 */
export function isRemoteSetUp(state: RemoteState): boolean {
  return (
    state.authenticatorReady &&
    (state.enabled || state.devices.length > 0 || state.temporaryDevices.length > 0)
  );
}

/** Runs a change on the laptop; false when it failed and `error` says why. */
export type RunRemote = (action: () => Promise<RemoteState>) => Promise<boolean>;

export function useRemoteAccess() {
  const [state, setState] = useState<RemoteState | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const revision = useRef(0);
  useEffect(() => {
    const api = window.droidex;
    if (!api) {
      setError('Open the desktop app to set up Remote.');
      return;
    }
    let active = true;
    const requestRevision = revision.current;
    const unsubscribe = api.onRemoteState((next) => {
      revision.current++;
      if (active) setState(next);
    });
    void api
      .getRemoteState()
      .then((next) => {
        if (active && revision.current === requestRevision) setState(next);
      })
      .catch((cause: unknown) => {
        if (active) setError(ipcErrorMessage(cause));
      });
    return () => {
      active = false;
      unsubscribe();
    };
  }, []);
  async function run(action: () => Promise<RemoteState>): Promise<boolean> {
    setBusy(true);
    setError('');
    const requestRevision = revision.current;
    try {
      const next = await action();
      if (revision.current === requestRevision) setState(next);
      return true;
    } catch (cause) {
      setError(ipcErrorMessage(cause));
      return false;
    } finally {
      setBusy(false);
    }
  }
  return { state, error, busy, run, setError };
}
