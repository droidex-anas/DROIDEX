import { useEffect, useRef, useState } from 'react';
import { AnimatePresence, LayoutGroup, motion } from 'framer-motion';
import { CornerDownLeft, X } from '@droidex/icons';
import { addressees, type BotSnapshot } from '@droidex/protocol';
import { bot } from '../../../features/bot/bot';
import { useBotTasks, useLookForBotTasks } from '../../../features/suggestions/useSuggestedTasks';
import { useTeammates } from '../../../features/teammates/client';
import { markdownToPlainText } from '../../../lib/markdownText';
import { workspaceName } from '../../../lib/workspaces';
import { EASE_SMOOTH_OUT, SPRING, TRANSITION, prefersReducedMotion } from '../../../lib/motion';
import type { ComposerHandle } from '../../composer/ComposerEditor';
import { usePromptPredictions } from '../../composer/usePromptPredictions';
import { useViewportLayout } from '../../../hooks/useViewportLayout';
import { Button } from '../../ui/Button';
import { isTextEntry } from '../../ui/openingFocus';
import { reactBot } from '../botReactions';
import { nameOf } from '../botView';
import { attempt, handOver, settle } from './act';
import { BOT_ID, cancelReply, read, setBotUi, useBotUi } from './botUi';
import { CHAT_DRAFT, isBlank, useDraft, type Said } from './draft';
import { Held, isHeld } from './Held';
import { useHoldsPage } from './pageControl';
import { MessageField } from './MessageField';
import { bubblesFor, type Bubble } from './suggestions';
import { TASK_ICONS } from './taskIcons';
import { excerpt, takesAnswer, writeMessage, type ThreadEntry } from './thread';
import { Unfold } from './Unfold';
import { useBotEscape } from './useBotEscape';

type Answerable = Extract<
  ThreadEntry,
  { kind: 'yours' | 'bots' | 'teammate' | 'decision' | 'offer' }
>;

function find(entries: readonly ThreadEntry[], id: string | null): Answerable | undefined {
  const entry = entries.find((candidate) => candidate.id === id);
  if (entry?.kind === 'decision') return takesAnswer(entry.decision) ? entry : undefined;
  if (entry?.kind === 'offer') return entry.message.step === 'ready' ? entry : undefined;
  return entry?.kind === 'yours' || entry?.kind === 'bots' || entry?.kind === 'teammate'
    ? entry
    : undefined;
}

function quoted(entry: Answerable): string {
  if (entry.kind === 'offer') {
    const { name, about } = entry.message.teammate;
    return `${name}: ${about}`;
  }
  if (entry.kind !== 'decision') return entry.message.text;
  const { subject } = entry.decision;
  return subject.kind === 'user-choice' ? subject.question : '';
}

/** Where you text the bot: a plain rounded field and a round send, with what you might say above. */
export function BotComposer({
  snapshot,
  entries,
  met,
  takesFocus,
  onReady,
  besidePanel,
}: {
  snapshot: BotSnapshot;
  entries: ThreadEntry[];
  met: boolean;
  takesFocus: boolean;
  onReady?: () => void;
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
  const teammates = useTeammates((all) => all.teammates);
  const teammate =
    answering?.kind === 'teammate'
      ? teammates.find(({ id }) => id === answering.message.teammate.id)
      : undefined;
  const to = teammate?.name ?? name;
  let placeholder = `Message ${to}`;
  if (asked) placeholder = 'Your answer';
  if (answering?.kind === 'offer') placeholder = 'What should change?';
  const drafting = !isBlank(draft);
  const { touch } = useViewportLayout();
  const free = met && !answering;
  const predictions = usePromptPredictions(ownChat ?? null, { drafting, free }, 'botPredictions');
  useLookForBotTasks();
  const { tasks } = useBotTasks();
  const bubbles = free && !drafting ? bubblesFor(snapshot, entries, predictions, tasks) : [];

  // You open a chat to write in it, and the welcome hands the keyboard over here.
  // A touch screen raises its keyboard only for a tap, so there the field
  // takes focus only from a field that has one.
  useEffect(() => {
    const active = document.activeElement;
    if (takesFocus && ready && (!touch || (active && isTextEntry(active)))) field.current?.focus();
  }, [takesFocus, ready, touch]);
  useBotEscape(cancelReply, answering !== undefined);
  useEffect(() => {
    if (replyTo) field.current?.focus();
  }, [replyTo]);

  const send = async (said: Said) => {
    cancelReply();
    // An answer to a teammate goes to it, as one that begins with its name does.
    const text =
      teammate && addressees(said.text, teammates).length === 0
        ? `@${teammate.name} ${said.text}`
        : said.text;
    const sent =
      answering?.kind === 'decision'
        ? await settle(answering.decision, { kind: 'answer', text: said.text })
        : await attempt(
            bot.sendHomeMessage(writeMessage({ ...said, text }, answering && quoted(answering))),
          );
    // What you were answering comes back with the words.
    if (!sent) setBotUi({ replyTo });
    else if (addressees(text, teammates).length === 0) reactBot(BOT_ID, { kind: 'attend' });
    return Boolean(sent);
  };

  return (
    // Apart from the header, whose changes would have it glide each time it grows.
    <LayoutGroup inherit={false}>
      <motion.div
        layout="position"
        layoutDependency={besidePanel}
        transition={SPRING.panel}
        data-keyboard-motion="avoid"
        className="bot-composer bot-measure relative z-20 col-start-1 row-start-2 pb-4"
      >
        {isHeld(snapshot) || holdsPage ? (
          <Held snapshot={snapshot} holdsPage={holdsPage} />
        ) : (
          <Bubbles bubbles={bubbles} />
        )}
        <MessageField
          draftId={CHAT_DRAFT}
          label={`Message ${to}`}
          placeholder={placeholder}
          // An answer to a question is words alone.
          wordsAlone={asked}
          above={
            <AnimatePresence initial={false}>
              {answering && (
                <Unfold key={answering.id} arriving>
                  <ReplyingTo entry={answering} name={name} />
                </Unfold>
              )}
            </AnimatePresence>
          }
          field={field}
          onReady={() => {
            setReady(true);
            onReady?.();
          }}
          onOpenPaste={({ id, text }) => {
            read({ text, pasteId: id });
          }}
          onSend={send}
        />
        <p className="bot-composer-note mt-2 select-none text-center text-caption text-muted">
          {name} can make mistakes. It asks you before it merges into your main branch.
        </p>
      </motion.div>
    </LayoutGroup>
  );
}

/** What you might say next, sent with a press. */
function Bubbles({ bubbles }: { bubbles: Bubble[] }) {
  const still = prefersReducedMotion();
  return (
    <div className="bot-composer-bubbles mb-2.5 flex min-h-control-sm flex-wrap justify-end gap-2">
      <AnimatePresence initial={false}>
        {bubbles.map(({ text, task }, index) => (
          <motion.div
            key={task ? `${task.workspace}:${task.key}` : text}
            className="min-w-0 max-w-full"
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
              icon={task && TASK_ICONS[task.kind]}
              title={task && `${workspaceName(task.workspace)} · ${task.why}`}
              className="max-w-full"
              onClick={(event) => {
                if (event.detail > 1) return;
                void (task ? handOver(task) : attempt(bot.sendHomeMessage(text)));
              }}
            >
              {text}
            </Button>
          </motion.div>
        ))}
      </AnimatePresence>
    </div>
  );
}

function ReplyingTo({ entry, name }: { entry: Answerable; name: string }) {
  let to = `Replying to ${entry.kind === 'yours' ? 'yourself' : name}`;
  if (entry.kind === 'teammate') to = `Replying to ${entry.message.teammate.name}`;
  if (entry.kind === 'decision') to = `Answering ${name}`;
  if (entry.kind === 'offer') to = 'Changing';
  return (
    <div className="flex items-center gap-2 py-1 pl-3 pr-1">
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
    </div>
  );
}
