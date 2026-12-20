import { useEffect, useRef, useState, type KeyboardEvent, type SyntheticEvent } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { ArrowUp, CornerDownLeft, Mic, Plus, X } from '@droidex/icons';
import { EASE_SMOOTH_OUT, SPRING, TRANSITION, prefersReducedMotion } from '../../../lib/motion';
import { Button } from '../../ui/Button';
import { Tooltip } from '../../ui/Tooltip';
import { cancelReply, excerpt, sendChip, sendText, type BotChatState } from './chatStore';
import { useBotEscape } from './useBotEscape';

const NOT_YET = 'Comes with the real bot';

/** Attachments and voice are part of the design but not wired yet: shown, quiet, and honest about it. */
function NotYet({ icon, label }: { icon: typeof Plus; label: string }) {
  return (
    <Tooltip label={NOT_YET}>
      <span className="flex">
        <Button
          variant="ghost"
          shape="round"
          icon={icon}
          aria-label={`${label} (${NOT_YET})`}
          disabled
        />
      </span>
    </Tooltip>
  );
}

/** Where you text the bot: a plain rounded field and a round send, with its answers-in-waiting above. */
export function BotComposer({ chat }: { chat: BotChatState }) {
  const [text, setText] = useState('');
  const field = useRef<HTMLTextAreaElement>(null);
  const naming = chat.facts.nameMode;
  const replyingTo = chat.items.find((item) => item.id === chat.replyTo);
  const repliedName =
    replyingTo?.kind === 'text' && replyingTo.from === 'you' ? 'yourself' : chat.name;

  useBotEscape(cancelReply, chat.replyTo !== null);
  useEffect(() => {
    if (chat.replyTo) field.current?.focus();
  }, [chat.replyTo]);

  const send = (event?: SyntheticEvent) => {
    event?.preventDefault();
    if (!text.trim()) return;
    sendText(text);
    setText('');
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) send(event);
  };

  const still = prefersReducedMotion();

  return (
    <motion.div
      layout="position"
      layoutDependency={chat.panel.open}
      transition={SPRING.panel}
      className="mx-auto w-full max-w-page-reading shrink-0 px-8 pb-4"
    >
      <div className="flex min-h-control-sm flex-wrap justify-end gap-1.5 pb-2">
        <AnimatePresence initial={false}>
          {chat.chips.map((chip, index) => (
            <motion.div
              key={chip}
              initial={still ? { opacity: 0 } : { opacity: 0, y: 6 }}
              animate={{
                opacity: 1,
                y: 0,
                transition: { duration: 0.2, ease: EASE_SMOOTH_OUT, delay: index * 0.03 },
              }}
              exit={{ opacity: 0, transition: TRANSITION.close }}
            >
              <Button
                size="sm"
                shape="round"
                onClick={() => {
                  sendChip(chip);
                }}
              >
                {chip}
              </Button>
            </motion.div>
          ))}
        </AnimatePresence>
      </div>
      <form onSubmit={send} className="rounded-2xl bg-elevated p-1">
        <AnimatePresence initial={false}>
          {replyingTo && (
            <motion.div
              key={replyingTo.id}
              initial={{ opacity: 0 }}
              animate={{ opacity: 1, transition: TRANSITION.open }}
              exit={{ opacity: 0, transition: TRANSITION.close }}
              className="flex items-center gap-2 py-1 pl-3 pr-1"
            >
              <CornerDownLeft className="size-icon-sm shrink-0 text-muted" aria-hidden="true" />
              <p className="min-w-0 flex-1 truncate text-body text-secondary">
                <span className="text-body-strong text-primary">Replying to {repliedName}</span>{' '}
                {excerpt(replyingTo)}
              </p>
              <Button
                variant="ghost"
                size="sm"
                shape="round"
                icon={X}
                aria-label="Cancel reply"
                onClick={cancelReply}
              />
            </motion.div>
          )}
        </AnimatePresence>
        <div className="flex items-end gap-1">
          <NotYet icon={Plus} label="Attach" />
          <textarea
            ref={field}
            value={text}
            rows={1}
            aria-label={naming ? 'Type a name' : `Message ${chat.name}`}
            placeholder={naming ? 'Type a name' : `Message ${chat.name}`}
            onChange={(event) => {
              setText(event.target.value);
            }}
            onKeyDown={onKeyDown}
            className="field-sizing-content max-h-32 min-h-control-md min-w-0 flex-1 resize-none bg-transparent px-1 py-1.5 text-body-lg text-primary placeholder:text-muted focus-visible:outline-none"
          />
          <NotYet icon={Mic} label="Voice" />
          <Button
            type="submit"
            variant="primary"
            shape="round"
            icon={ArrowUp}
            aria-label="Send"
            disabled={!text.trim()}
          />
        </div>
      </form>
      <p className="mt-2 select-none text-center text-caption text-muted">
        {chat.name} checks with you before it sends, merges or deletes.
      </p>
    </motion.div>
  );
}
