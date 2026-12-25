import { AnimatePresence, motion } from 'framer-motion';
import { useState } from 'react';
import type { RemoteState } from '../../packages/remote/src/desktop';
import { RemoteIntro } from '../features/remote/RemoteIntro';
import { useRemoteAccess } from '../features/remote/useRemoteAccess';
import { useStoreSelector } from '../hooks/useStore';
import { EASE_SMOOTH_OUT, TRANSITION } from '../lib/motion';
import { RemoteManagement } from './RemoteManagement';
import { RemoteOnboarding } from './RemoteOnboarding';
import { RelaySection } from './RemoteRelay';
import { PageHeader } from './ui/Page';

type RemoteView = 'intro' | 'setup' | 'management';

// Setup ends when the authenticator is linked and Remote has run: the
// management view then owns switching off, and the journey does not come back
// for someone who only turns it off for a while.
function isSetUp(state: RemoteState): boolean {
  return (
    state.authenticatorReady &&
    (state.enabled || state.devices.length > 0 || state.temporaryDevices.length > 0)
  );
}

export function RemoteSettings() {
  const { state, error, busy, run, setError } = useRemoteAccess();
  // Set when setup's last step switches Remote on, so the management view can
  // confirm that it went live.
  const [arriving, setArriving] = useState(false);
  const deepLinked = useStoreSelector(
    ({ settingsRequest }) =>
      settingsRequest?.tab === 'Remote' && settingsRequest.step !== undefined,
  );
  const [started, setStarted] = useState(deepLinked);
  const header = (
    <PageHeader
      title="Remote"
      description="Use DROIDEX on this laptop from your phone, tablet or another computer."
    />
  );
  if (!state)
    return (
      <>
        {header}
        {error && (
          <p className="mt-6 text-body text-danger" role="alert">
            {error}
          </p>
        )}
      </>
    );
  const ready = isSetUp(state);
  // The introduction is for someone who has never been here; a half-finished
  // setup goes straight back to its step.
  const isNew = !started && !state.usernameClaimed;
  let view: RemoteView = 'setup';
  if (ready) view = 'management';
  else if (isNew) view = 'intro';
  return (
    <div className="relative flex flex-col gap-6">
      {header}
      <AnimatePresence mode="popLayout" initial={false}>
        <motion.div
          key={view}
          className="flex flex-col gap-6"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1, transition: { duration: 0.2, ease: EASE_SMOOTH_OUT } }}
          exit={{ opacity: 0, transition: TRANSITION.close }}
        >
          {view === 'intro' && (
            <RemoteIntro
              onStart={() => {
                setStarted(true);
              }}
            />
          )}
          {view === 'management' && (
            <RemoteManagement
              state={state}
              busy={busy}
              error={error}
              run={run}
              setError={setError}
              arriving={arriving}
              onArrived={() => {
                setArriving(false);
              }}
            />
          )}
          {view === 'setup' && (
            <RemoteOnboarding
              state={state}
              busy={busy}
              error={error}
              run={run}
              setError={setError}
              onTurnOn={() => {
                setArriving(true);
              }}
            />
          )}
        </motion.div>
      </AnimatePresence>
      {view !== 'intro' && <RelaySection state={state} busy={busy} run={run} />}
    </div>
  );
}
