import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { Check } from '@droidex/icons';
import { Kbd } from '../../ui/Kbd';
import { cn } from '../../ui/cn';
import { BubbleShell } from './BotBubble';
import { pickChoice } from './chatStore';
import type { ChatItem } from './types';

type Choice = Extract<ChatItem, { kind: 'choice' }>;

const BLINK_MS = 90;

/** A number key picks an answer when you are not typing something else. */
function answersKey(event: globalThis.KeyboardEvent): boolean {
  if (event.metaKey || event.ctrlKey || event.altKey || event.repeat) return false;
  const target = event.target;
  if (!(target instanceof HTMLElement)) return true;
  if (target.closest('[role="dialog"], [role="menu"]') || target.isContentEditable) return false;
  if (target instanceof HTMLTextAreaElement) return target.value === '';
  return !(target instanceof HTMLInputElement || target instanceof HTMLSelectElement);
}

/**
 * A question the bot texts you with its answers in the bubble, as in Dots: each
 * answer its own row with its number key. A pick blinks once like a menu item,
 * its number turns into a check, and the rest go quiet.
 */
export function ChoiceBlock({
  item,
  answering,
  first,
  last,
  arriving,
}: {
  item: Choice;
  /** The newest open question: it shows and takes the number keys. */
  answering: boolean;
  first: boolean;
  last: boolean;
  arriving: boolean;
}) {
  const [blinking, setBlinking] = useState<string | null>(null);
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);
  const open = item.picked === null && blinking === null;

  const choose = useRef((option: string) => {
    setBlinking(option);
    window.setTimeout(() => {
      setBlinking(null);
      pickChoice(item.id, option);
    }, BLINK_MS * 2);
  }).current;

  useEffect(() => {
    if (!open || !answering) return;
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      const index = Number(event.key) - 1;
      if (!(index >= 0 && index < item.options.length) || !answersKey(event)) return;
      event.preventDefault();
      choose(item.options[index]);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [open, answering, item.options, choose]);

  const onArrows = (event: KeyboardEvent) => {
    const step = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[event.key];
    if (step === undefined) return;
    event.preventDefault();
    const from = buttons.current.findIndex((button) => button === document.activeElement);
    const to = (from + step + item.options.length) % item.options.length;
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
        <p className="text-prose">{item.prompt}</p>
        {item.note && <p className="mt-0.5 text-caption text-muted">{item.note}</p>}
      </div>
      <div
        role={open ? 'group' : undefined}
        aria-label={item.prompt}
        onKeyDown={onArrows}
        className="flex flex-col gap-1"
      >
        {item.options.map((option, index) => {
          const picked = item.picked === option;
          const quiet = item.picked !== null && !picked;
          return (
            <button
              key={option}
              ref={(button) => {
                buttons.current[index] = button;
              }}
              type="button"
              disabled={!open && blinking !== option}
              aria-pressed={picked}
              aria-keyshortcuts={open && answering ? String(index + 1) : undefined}
              onClick={() => {
                if (open) choose(option);
              }}
              className={cn(
                'flex h-control-md items-center gap-3 rounded-lg pl-2.5 pr-1.5 text-left text-body-lg transition duration-quick ease-out',
                picked || blinking === option ? 'bg-active' : 'bg-active/50',
                open && 'hover:bg-active',
                blinking === option && 'bot-choice-blink',
                quiet && 'text-muted',
              )}
            >
              <span className="min-w-0 flex-1 truncate">{option}</span>
              <span className="flex size-5 shrink-0 items-center justify-center">
                <AnimatePresence initial={false} mode="popLayout">
                  {picked ? (
                    <motion.span
                      key="check"
                      initial={{ opacity: 0, filter: 'blur(2px)', scale: 0.9 }}
                      animate={{ opacity: 1, filter: 'blur(0px)', scale: 1 }}
                      transition={{ duration: 0.18, ease: 'easeInOut' }}
                    >
                      <Check className="size-icon-md" aria-hidden="true" />
                    </motion.span>
                  ) : (
                    item.picked === null &&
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
      </div>
    </BubbleShell>
  );
}
