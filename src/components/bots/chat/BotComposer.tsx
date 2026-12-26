import { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { CornerDownLeft, X } from '@droidex/icons';
import type { BotSnapshot } from '@droidex/protocol';
import { bot } from '../../../features/bot/bot';
import { markdownToPlainText } from '../../../lib/markdownText';
import { EASE_SMOOTH_OUT, SPRING, TRANSITION, prefersReducedMotion } from '../../../lib/motion';
import type { ComposerHandle } from '../../composer/ComposerEditor';
import { useViewportLayout } from '../../../hooks/useViewportLayout';
import { Button } from '../../ui/Button';
import { isTextEntry } from '../../ui/openingFocus';
import { reactBot } from '../botReactions';
import { nameOf } from '../botView';
import { attempt, settle } from './act';
import { BOT_ID, cancelReply, setBotUi, useBotUi } from './botUi';
import { CHAT_DRAFT, useDraft, type Said } from './draft';
import { Held, isHeld } from './Held';
import { useHoldsPage } from './pageControl';
import { MessageField } from './MessageField';
import { suggestionsFor } from './suggestions';
import { excerpt, takesAnswer, writeMessage, type ThreadEntry } from './thread';
import { useBotEscape } from './useBotEscape';

type Answerable = Extract<ThreadEntry, { kind: 'yours' | 'bots' | 'decision' }>;

function find(entries: readonly ThreadEntry[], id: string | null): Answerable | undefined {
  const entry = entries.find((candidate) => candidate.id === id);
  if (entry?.kind === 'decision') return takesAnswer(entry.decision) ? entry : undefined;
  return entry?.kind === 'yours' || entry?.kind === 'bots' ? entry : undefined;
}

function quoted(entry: Answerable): string {
  if (entry.kind !== 'decision') return entry.message.text;
  const { subject } = entry.decision;
  return subject.kind === 'user-choice' ? subject.question : '';
}

/** Where you text the bot: a plain rounded field and a round send, with what you might say above. */
export function BotComposer({
  snapshot,
  entries,
  met,
  besidePanel,
}: {
  snapshot: BotSnapshot;
  entries: ThreadEntry[];
  met: boolean;
  besidePanel: boolean;
}) {
  const draft = useDraft(CHAT_DRAFT);
  const field = useRef<ComposerHandle>(null);
  const [ready, setReady] = useState(false);
  const { replyTo, panel, pageWindow } = useBotUi();
  const answering = find(entries, replyTo);
  const name = nameOf(snapshot);
  const ownChat = snapshot.home.activeAppSessionId;
  // The page itself says so while it is open.
  const pageShown =
    pageWindow === ownChat ||
    (panel.open && panel.page.kind === 'browser' && panel.page.chat === ownChat);
  const holdsPage = useHoldsPage(ownChat) && !pageShown;
  const asked = answering?.kind === 'decision';
  const suggestions =
    met && draft.text === '' && draft.files.length + draft.library.length === 0 && !answering
      ? suggestionsFor(snapshot, entries)
      : [];

  // You open a chat to write in it, and the welcome hands the keyboard over here.
  // A touch screen raises its keyboard only for a tap, so there the field
  // takes focus only from a field that has one.
  const { touch } = useViewportLayout();
  useEffect(() => {
    const active = document.activeElement;
    if (met && ready && (!touch || (active && isTextEntry(active)))) field.current?.focus();
  }, [met, ready, touch]);
  useBotEscape(cancelReply, answering !== undefined);
  useEffect(() => {
    if (replyTo) field.current?.focus();
  }, [replyTo]);

  // The calendar starts a text here for you to finish.
  useEffect(() => {
    if (draft.started === 0) return;
    field.current?.select(Infinity);
    field.current?.focus();
  }, [draft.started]);

  const send = async (said: Said) => {
    cancelReply();
    const sent =
      answering?.kind === 'decision'
        ? await settle(answering.decision, { kind: 'answer', text: said.text })
        : await attempt(bot.sendHomeMessage(writeMessage(said, answering?.message.text)));
    // What you were answering comes back with the words.
    if (!sent) setBotUi({ replyTo });
    else reactBot(BOT_ID, { kind: 'attend' });
    return Boolean(sent);
  };

  return (
    <motion.div
      layout="position"
      layoutDependency={besidePanel}
      transition={SPRING.panel}
      data-keyboard-motion="avoid"
      className="bot-measure shrink-0 pb-4"
    >
      {isHeld(snapshot) || holdsPage ? (
        <Held snapshot={snapshot} holdsPage={holdsPage} />
      ) : (
        <Suggestions suggestions={suggestions} />
      )}
      <MessageField
        draftId={CHAT_DRAFT}
        label={`Message ${name}`}
        placeholder={asked ? 'Your answer' : `Message ${name}`}
        // An answer to a question is words alone.
        wordsAlone={asked}
        above={
          <AnimatePresence initial={false}>
            {answering && <ReplyingTo key={answering.id} entry={answering} name={name} />}
          </AnimatePresence>
        }
        field={field}
        onReady={() => {
          setReady(true);
        }}
        onSend={send}
      />
      <p className="mt-2 select-none text-center text-caption text-muted">
        {name} can make mistakes. It asks you before anything risky.
      </p>
    </motion.div>
  );
}

function Suggestions({ suggestions }: { suggestions: string[] }) {
  const still = prefersReducedMotion();
  return (
    <div className="mb-2.5 flex min-h-control-sm flex-wrap justify-end gap-2">
      <AnimatePresence initial={false}>
        {suggestions.map((suggestion, index) => (
          <motion.div
            key={suggestion}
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
                void attempt(bot.sendHomeMessage(suggestion));
              }}
            >
              {suggestion}
            </Button>
          </motion.div>
        ))}
      </AnimatePresence>
    </div>
  );
}

function ReplyingTo({ entry, name }: { entry: Answerable; name: string }) {
  let to = `Replying to ${entry.kind === 'yours' ? 'yourself' : name}`;
  if (entry.kind === 'decision') to = `Answering ${name}`;
  return (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1, transition: TRANSITION.open }}
      exit={{ opacity: 0, transition: TRANSITION.close }}
      className="flex items-center gap-2 py-1 pl-3 pr-1"
    >
      <CornerDownLeft className="size-icon-sm shrink-0 text-muted" aria-hidden="true" />
      <p className="min-w-0 flex-1 truncate text-body text-secondary">
        <span className="text-body-strong text-primary">{to}</span>{' '}
        {markdownToPlainText(excerpt(quoted(entry)))}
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
  );
}
