import { useState } from 'react';
import { motion } from 'framer-motion';
import { SPRING, TRANSITION, prefersReducedMotion } from '../../../lib/motion';
import { Button } from '../../ui/Button';
import { BotAvatar } from '../BotAvatar';
import { reactBot } from '../botReactions';
import { FACE_LAYOUT_ID } from './BotHeader';
import { BOT_ID, sendBotEvent, type BotChatState } from './chatStore';

/** How long the bot stretches awake before it gets up and starts talking. */
const GETTING_UP_MS = 520;

/** Before you have met: the bot asleep, and one way to wake it. */
export function BotWake({ chat }: { chat: BotChatState }) {
  const [waking, setWaking] = useState(false);

  const wake = () => {
    if (waking) return;
    setWaking(true);
    if (prefersReducedMotion()) {
      sendBotEvent({ type: 'wake' });
      return;
    }
    reactBot(BOT_ID, { kind: 'hop' });
    window.setTimeout(() => {
      sendBotEvent({ type: 'wake' });
    }, GETTING_UP_MS);
  };

  return (
    <div className="flex flex-1 flex-col items-center justify-center pb-24 text-center">
      <motion.div layoutId={FACE_LAYOUT_ID} transition={SPRING.panel}>
        <BotAvatar
          look={chat.look}
          mood={waking ? 'idle' : 'asleep'}
          size={96}
          botId={BOT_ID}
          interactive
        />
      </motion.div>
      <motion.div
        animate={{ opacity: waking ? 0 : 1 }}
        transition={waking ? TRANSITION.close : TRANSITION.open}
        className="mt-6 flex max-w-sm flex-col items-center"
      >
        <h2 className="text-subheading text-primary">Meet your {chat.name}</h2>
        <p className="mt-1 text-body text-muted">
          It keeps your day moving: hands work to chats and projects, and brings you only what needs
          you.
        </p>
        <Button variant="primary" className="mt-5" disabled={waking} onClick={wake}>
          Wake it up
        </Button>
      </motion.div>
    </div>
  );
}
