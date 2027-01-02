import { AnimatePresence, motion } from 'framer-motion';
import { Plus } from '@droidex/icons';
import { useState } from 'react';
import { AddPhoneDialog } from '../features/remote/AddPhoneDialog';
import { RemoteIntro } from '../features/remote/RemoteIntro';
import { isRemoteSetUp, type useRemoteAccess } from '../features/remote/useRemoteAccess';
import { useStoreSelector } from '../hooks/useStore';
import { EASE_SMOOTH_OUT, TRANSITION } from '../lib/motion';
import { RemoteManagement } from './RemoteManagement';
import { RemoteOnboarding } from './RemoteOnboarding';
import { RelayRow } from './RemoteRelay';
import { Button } from './ui/Button';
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
  // Setup's last step opens it too: the first phone is what Remote was set up for.
  const [isAdding, setIsAdding] = useState(false);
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
  const link = state?.enabled ? state.pairingUrl : undefined;
  return (
    <section className="relative">
      {!(isAlone && view === 'intro') && (
        <SectionHeader
          title="Phones and browsers"
          action={
            view === 'management' && (
              <Button
                size="sm"
                icon={Plus}
                disabled={!link}
                onClick={() => {
                  setIsAdding(true);
                }}
              >
                Add a phone
              </Button>
            )
          }
        />
      )}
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
                    setIsAdding(true);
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
      {state && link && isAdding && (
        <AddPhoneDialog
          state={state}
          url={link}
          onClose={() => {
            setIsAdding(false);
          }}
        />
      )}
    </section>
  );
}
