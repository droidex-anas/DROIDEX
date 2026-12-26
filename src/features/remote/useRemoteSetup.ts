import { useEffect, useState } from 'react';
import type { RemoteSetup, RemoteState } from '../../../packages/remote/src/desktop';
import { ipcErrorMessage } from '../../lib/ipcError';

export type RemoteSetupStep = 1 | 2 | 3;

/** The authenticator secret step 2 shows: on its way, here, or why it did not come. */
export type RemoteSetupSecret =
  | { status: 'loading' }
  | { status: 'ready'; setup: RemoteSetup }
  | { status: 'failed'; message: string };

const LOADING: RemoteSetupSecret = { status: 'loading' };

/**
 * Where the one-time Remote setup stands. The step derives from the remote
 * state, so a half-finished setup resumes where it stopped: step 1 is done
 * once the relay gave this laptop the username, step 2 once the authenticator
 * is linked. Back reopens step 1 while the username can still change.
 */
export function useRemoteSetup(state: RemoteState) {
  const [editingIdentity, setEditingIdentity] = useState(false);
  const [secret, setSecret] = useState(LOADING);
  const [attempt, setAttempt] = useState(0);

  const identityReady = state.usernameClaimed && state.profile.displayName !== '';
  let step: RemoteSetupStep = 3;
  if (!state.authenticatorReady) step = identityReady && !editingIdentity ? 2 : 1;

  const onSecretStep = step === 2;
  useEffect(() => {
    if (!onSecretStep) return;
    const api = window.droidex;
    if (!api) return;
    let active = true;
    api.setupRemoteAuthenticator().then(
      (setup) => {
        if (active) setSecret({ status: 'ready', setup });
      },
      (cause: unknown) => {
        if (active) setSecret({ status: 'failed', message: ipcErrorMessage(cause) });
      },
    );
    return () => {
      active = false;
    };
  }, [onSecretStep, attempt]);

  return {
    step,
    secret,
    retrySecret: () => {
      setSecret(LOADING);
      setAttempt((count) => count + 1);
    },
    editIdentity: () => {
      setSecret(LOADING);
      setEditingIdentity(true);
    },
    identitySaved: () => {
      setEditingIdentity(false);
    },
  };
}
