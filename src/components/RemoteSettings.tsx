import { AnimatePresence, motion } from 'framer-motion';
import { useState } from 'react';
import { RemoteIntro } from '../features/remote/RemoteIntro';
import { isRemoteSetUp, type useRemoteAccess } from '../features/remote/useRemoteAccess';
import { useStoreSelector } from '../hooks/useStore';
import { EASE_SMOOTH_OUT, TRANSITION } from '../lib/motion';
import { RemoteManagement } from './RemoteManagement';
import { RemoteOnboarding } from './RemoteOnboarding';
import { RelayRow } from './RemoteRelay';
import { Card } from './ui/Card';
import { SectionHeader } from './ui/SectionHeader';

type RemoteView = 'intro' | 'setup' | 'management';

/** Phones and browsers on the Connections page: setting Remote up, then its link and settings. */
export function RemoteSettings({
  remote: { state, error, busy, run, setError },
  isAlone,
}: {
  remote: ReturnType<typeof useRemoteAccess>;
  /** Nothing else is on the tab, so the introduction needs no heading. */
  isAlone: boolean;
}) {
  // Set when setup's last step switches Remote on, so the management view can
  // confirm that it went live.
  const [arriving, setArriving] = useState(false);
  const deepLinked = useStoreSelector(
    ({ settingsRequest }) =>
      settingsRequest?.tab === 'Connections' && settingsRequest.start === true,
  );
  const [started, setStarted] = useState(deepLinked);
  // The introduction is for someone who has never been here; a half-finished
  // setup goes straight back to its step.
  let view: RemoteView = 'setup';
  if (state && isRemoteSetUp(state)) view = 'management';
  else if (!started && !state?.usernameClaimed) view = 'intro';
  return (
    <section className="relative">
      {!(isAlone && view === 'intro') && <SectionHeader title="Phones and browsers" />}
      {!state && (
        <p role="alert" className="text-body text-danger">
          {error}
        </p>
      )}
      {state && (
        <AnimatePresence mode="popLayout" initial={false}>
          <motion.div
            key={view}
            className="flex flex-col gap-3"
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
              <>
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
                <Card>
                  <RelayRow state={state} busy={busy} run={run} />
                </Card>
              </>
            )}
          </motion.div>
        </AnimatePresence>
      )}
    </section>
  );
}
