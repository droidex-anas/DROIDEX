import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { Check, CornerDownLeft } from '@droidex/icons';
import type { BotDecisionView } from '@droidex/protocol';
import { useStoreSelector } from '../../../hooks/useStore';
import { holdsWords } from '../../../lib/holdsWords';
import { Kbd } from '../../ui/Kbd';
import { cn } from '../../ui/cn';
import { settle } from './act';
import { BubbleShell } from './BotBubble';
import { setBotUi, useBotUi } from './botUi';
import { takesAnswer } from './thread';

type Question = Extract<BotDecisionView['subject'], { kind: 'user-choice' }>;

const BLINK_MS = 90;

/** A number key picks an answer when you are not typing something else. */
function answersKey(event: globalThis.KeyboardEvent): boolean {
  if (event.metaKey || event.ctrlKey || event.altKey || event.repeat) return false;
  const target = event.target;
  if (!(target instanceof HTMLElement)) return true;
  if (target.closest('[role="dialog"], [role="menu"]')) return false;
  if (target instanceof HTMLInputElement || target instanceof HTMLSelectElement) return false;
  return !holdsWords(target);
}

/**
 * A question the bot texts you with its answers in the bubble, as in Dots: each
 * answer its own row with its number key. A pick blinks once like a menu item,
 * its number turns into a check, and the rest go quiet. None of them fits? The
 * last row takes your own words, from the field below.
 */
export function ChoiceBlock({
  decision,
  subject,
  answering,
  first,
  last,
  arriving,
}: {
  decision: BotDecisionView;
  subject: Question;
  /** The newest open question: it shows and takes the number keys. */
  answering: boolean;
  first: boolean;
  last: boolean;
  arriving: boolean;
}) {
  const [blinking, setBlinking] = useState<string | null>(null);
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);
  const { question, options, recommendation } = subject;
  const choice = decision.settlement?.choice;
  const picked = choice?.kind === 'option' ? choice.option : null;
  const said = choice?.kind === 'answer' ? choice.text : null;
  const waiting = takesAnswer(decision);
  const open = waiting && blinking === null;

  const choose = useCallback(
    (option: string) => {
      setBlinking(option);
      window.setTimeout(() => {
        setBlinking(null);
        void settle(decision, { kind: 'option', option });
      }, BLINK_MS * 2);
    },
    [decision],
  );

  const settingsOpen = useStoreSelector((state) => state.settingsOpen);
  // Your own words can start with a number too.
  const inYourWords = useBotUi().replyTo !== null;
  useEffect(() => {
    if (!open || !answering || settingsOpen || inYourWords) return;
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      const index = Number(event.key) - 1;
      if (!(index >= 0 && index < options.length) || !answersKey(event)) return;
      // The welcome covers the chat it is in.
      if (buttons.current[0]?.closest('[inert]')) return;
      event.preventDefault();
      choose(options[index]);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [open, answering, settingsOpen, inYourWords, options, choose]);

  const onArrows = (event: KeyboardEvent) => {
    const step = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[event.key];
    if (step === undefined) return;
    event.preventDefault();
    const from = buttons.current.findIndex((button) => button === document.activeElement);
    const to = (from + step + options.length) % options.length;
    buttons.current[to]?.focus();
  };

  return (
    <BubbleShell
      from="bot"
      first={first}
      last={last}
      arriving={arriving}
      className="w-fit min-w-80 max-w-full p-1.5"
    >
      <div className="px-2.5 pb-2.5 pt-1.5">
        <p className="text-prose">{question}</p>
      </div>
      <div
        role={open ? 'group' : undefined}
        aria-label={question}
        onKeyDown={onArrows}
        className="flex flex-col gap-1"
      >
        {options.map((option, index) => {
          const chosen = picked === option;
          const quiet = !waiting && !chosen;
          return (
            <button
              key={option}
              ref={(button) => {
                buttons.current[index] = button;
              }}
              type="button"
              disabled={!open && blinking !== option}
              aria-pressed={chosen}
              aria-keyshortcuts={open && answering ? String(index + 1) : undefined}
              onClick={() => {
                if (open) choose(option);
              }}
              className={cn(
                'flex h-control-md items-center gap-3 rounded-lg pl-2.5 pr-1.5 text-left text-body-lg transition duration-quick ease-out',
                chosen || blinking === option ? 'bg-active' : 'bg-active/50',
                open && 'hover:bg-active',
                blinking === option && 'bot-choice-blink',
                quiet && 'text-muted',
              )}
            >
              <span className="min-w-0 flex-1 truncate">{option}</span>
              {waiting && option === recommendation && (
                <span className="shrink-0 text-body text-muted">Suggested</span>
              )}
              <span className="flex size-5 shrink-0 items-center justify-center">
                <AnimatePresence initial={false} mode="popLayout">
                  {chosen ? (
                    <motion.span
                      key="check"
                      initial={{ opacity: 0, filter: 'blur(2px)', scale: 0.9 }}
                      animate={{ opacity: 1, filter: 'blur(0px)', scale: 1 }}
                      transition={{ duration: 0.18, ease: 'easeInOut' }}
                    >
                      <Check className="size-icon-md" aria-hidden="true" />
                    </motion.span>
                  ) : (
                    waiting &&
                    answering && (
                      <motion.span
                        key="key"
                        exit={{ opacity: 0, filter: 'blur(2px)', scale: 0.9 }}
                        transition={{ duration: 0.12, ease: 'easeInOut' }}
                      >
                        <Kbd className="flex size-5 items-center justify-center px-0">
                          {index + 1}
                        </Kbd>
                      </motion.span>
                    )
                  )}
                </AnimatePresence>
              </span>
            </button>
          );
        })}
        {open && (
          <button
            type="button"
            onClick={() => {
              setBotUi({ replyTo: decision.id });
            }}
            className="flex h-control-md items-center gap-3 rounded-lg pl-2.5 pr-1.5 text-left text-body-lg text-secondary transition-colors duration-quick ease-out hover:bg-active"
          >
            <span className="min-w-0 flex-1 truncate">Something else</span>
            <span className="flex size-5 shrink-0 items-center justify-center">
              <CornerDownLeft className="size-icon-sm" aria-hidden="true" />
            </span>
          </button>
        )}
        {said && (
          <p className="flex min-h-control-md items-center gap-3 rounded-lg bg-active py-1.5 pl-2.5 pr-1.5 text-body-lg">
            <span className="min-w-0 flex-1 whitespace-pre-wrap break-words">{said}</span>
            <span className="flex size-5 shrink-0 items-center justify-center">
              <Check className="size-icon-md" aria-hidden="true" />
            </span>
          </p>
        )}
      </div>
    </BubbleShell>
  );
}
