import { AnimatePresence, motion } from 'framer-motion';
import type { PcKind } from '@droidex/protocol/wire';
import { TRANSITION } from '../../lib/motion';
import { Display, Horizon, MacBook, MacMini, type LinkStage } from '../scenes/Machines';

/** This computer and the other one, on every step of linking them. */
export function PcPicture({
  kind,
  stage,
  wide,
}: {
  kind: PcKind;
  stage: LinkStage;
  wide?: boolean;
}) {
  return (
    <Horizon stage={stage} wide={wide}>
      <MacBook shows={stage === 'linked' ? 'chat' : 'new'} />
      <AnimatePresence initial={false}>
        <motion.div
          key={kind}
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={TRANSITION.move}
        >
          {kind === 'worker' ? <MacMini stage={stage} /> : <Display stage={stage} />}
        </motion.div>
      </AnimatePresence>
    </Horizon>
  );
}
