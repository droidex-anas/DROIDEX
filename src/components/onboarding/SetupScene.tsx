import { AnimatePresence, motion } from 'framer-motion';
import type { ProviderKind } from '@droidex/protocol';
import { RemoteFilm } from '../../features/remote/RemoteFilm';
import { AppFilm, NewChatScene } from '../../features/scenes/AppScene';
import type { FlowStep } from './agents';
import '../ui/announcement.css';

/** The right side of setup: DROIDEX itself, following what the step on the left decides. */
export function SetupScene({
  step,
  agents,
  current,
}: {
  step: FlowStep;
  agents: readonly ProviderKind[];
  current: ProviderKind;
}) {
  // Choosing agents and their defaults is one picture, which stays as the step changes.
  const picture = step === 'defaults' ? 'agents' : step;
  return (
    <div className="announcement-sky ob-sky absolute inset-0 overflow-hidden rounded-lg">
      <AnimatePresence initial={false}>
        <motion.div
          key={picture}
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.45 }}
          className="absolute inset-0"
        >
          {picture === 'welcome' && <AppFilm />}
          {picture === 'agents' && <NewChatScene agents={agents} current={current} />}
          {picture === 'remote' && <RemoteFilm shape="tall" />}
        </motion.div>
      </AnimatePresence>
    </div>
  );
}
