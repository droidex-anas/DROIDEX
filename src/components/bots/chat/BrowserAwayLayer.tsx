import { createPortal } from 'react-dom';
import { AnimatePresence, motion } from 'framer-motion';
import { SPRING, TRANSITION, prefersReducedMotion } from '../../../lib/motion';
import { openBotChat, useBotChatOpen } from '../botChatOpen';
import { BrowserAway } from '../kit/BrowserCards';
import { useBotChat } from './chatStore';
import { SamplePage } from './SamplePage';

/** The bot's browser in the corner of the app while it works and you are somewhere else. */
export default function BrowserAwayLayer() {
  const chat = useBotChat();
  const chatOpen = useBotChatOpen();
  const item = chat.items.findLast((candidate) => candidate.kind === 'browser');
  const live = !chatOpen && item !== undefined && item.browser.mood !== 'done';
  return createPortal(
    <AnimatePresence>
      {live && (
        <motion.div
          initial={{ opacity: 0, y: prefersReducedMotion() ? 0 : 16 }}
          animate={{ opacity: 1, y: 0, transition: SPRING.panel }}
          exit={{ opacity: 0, transition: TRANSITION.close }}
          className="fixed bottom-5 right-5 z-popover"
        >
          <BrowserAway
            name={chat.name}
            browser={item.browser}
            look={chat.look}
            page={<SamplePage page={item.page} />}
            onOpen={openBotChat}
          />
        </motion.div>
      )}
    </AnimatePresence>,
    document.body,
  );
}
