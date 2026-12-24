import { useEffect, useRef, useState } from 'react';
import { motion } from 'framer-motion';
import type { BotReceiptState } from '@droidex/protocol';
import { Button } from '../../ui/Button';
import { bot } from '../../../features/bot/bot';
import { attempt } from './act';
import { formatTime } from './chatTime';
import type { YourMessage } from './thread';

/** When this window saw each text get read. Bot keeps that it was, not when. */
const readTimes = new Map<string, number>();
/** Read this soon after you sent it, "now" is when. */
const JUST_SENT_MS = 60_000;

/** "Delivered", then "Read 2:03 PM" once the bot has it, under your latest message. */
export function Receipt({ message }: { message: YourMessage }) {
  const { id, at, delivery } = message;
  const [readAt, setReadAt] = useState(readTimes.get(id));
  const wasWaiting = useRef(false);

  useEffect(() => {
    if (delivery === 'queued') wasWaiting.current = true;
    if (delivery !== 'delivered' || readTimes.has(id)) return;
    const now = Date.now();
    if (!wasWaiting.current && now - at > JUST_SENT_MS) return;
    readTimes.set(id, now);
    setReadAt(now);
  }, [id, at, delivery]);

  if (delivery !== 'queued' && delivery !== 'delivered') return null;
  const read = delivery === 'delivered';
  return (
    <motion.p
      key={delivery}
      initial={{ opacity: 0, filter: 'blur(2px)' }}
      animate={{ opacity: 1, filter: 'blur(0px)' }}
      transition={{ duration: 0.18, ease: 'easeInOut' }}
      className="select-none self-end pt-1.5 text-caption text-muted"
    >
      {read ? (
        <>
          <span className="text-secondary">Read</span> {readAt && formatTime(readAt)}
        </>
      ) : (
        'Delivered'
      )}
    </motion.p>
  );
}

const LOST: Partial<Record<BotReceiptState, string>> = {
  'not-delivered': 'Not delivered',
  refused: 'Not delivered',
  failed: 'Not delivered',
  unknown: 'May not have arrived',
};

/** Under a text that did not get there, and the way to send it again. */
export function NotDelivered({ message }: { message: YourMessage }) {
  const lost = LOST[message.delivery];
  if (!lost) return null;
  return (
    <p className="flex select-none items-center gap-2 self-end pt-1.5 text-caption text-danger">
      {lost}
      <Button
        size="sm"
        onClick={() => {
          void attempt(bot.sendHomeMessage(message.text));
        }}
      >
        Send again
      </Button>
    </p>
  );
}
