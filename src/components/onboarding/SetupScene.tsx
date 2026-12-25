import type { CSSProperties } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import type { ProviderKind } from '@droidex/protocol';
import { RemoteFilm } from '../../features/remote/RemoteFilm';
import { AppFilm, NewChatScene } from '../../features/scenes/AppScene';
import type { FlowStep } from './agents';
import '../ui/announcement.css';

const SKY: Record<FlowStep, string> = {
  welcome: 'blue',
  agents: 'violet',
  defaults: 'violet',
  remote: 'teal',
};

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
  const sky = SKY[step];
  return (
    <AnimatePresence initial={false}>
      <motion.div
        key={sky}
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={{ opacity: 0 }}
        transition={{ duration: 0.45 }}
        className="announcement-sky ob-sky absolute inset-0 overflow-hidden rounded-lg"
        style={{ '--sky': `var(--presence-${sky})` } as CSSProperties}
      >
        {step === 'welcome' && <AppFilm />}
        {(step === 'agents' || step === 'defaults') && (
          <NewChatScene agents={agents} current={current} />
        )}
        {step === 'remote' && <RemoteFilm shape="tall" />}
      </motion.div>
    </AnimatePresence>
  );
}
