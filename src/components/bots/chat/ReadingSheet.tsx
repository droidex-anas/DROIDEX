import { useEffect, useRef, useState } from 'react';
import {
  AnimatePresence,
  animate,
  motion,
  useIsPresent,
  useMotionValue,
  useTransform,
  type PanInfo,
} from 'framer-motion';
import { CircleCheckFilled, Copy, CornerDownLeft, X } from '@droidex/icons';
import { TeammateFace } from '../../../features/teammates/TeammateFace';
import { useViewportLayout } from '../../../hooks/useViewportLayout';
import { SPRING, TRANSITION, prefersReducedMotion } from '../../../lib/motion';
import { lineCountLabel } from '../../../lib/pastedText';
import { Markdown } from '../../Markdown';
import { useCopiedFlash } from '../../transcript/primitives';
import { Button } from '../../ui/Button';
import { ScrollEdgeFade } from '../../ui/ScrollEdgeFade';
import { Tooltip } from '../../ui/Tooltip';
import { useScrolling } from '../../ui/useScrolling';
import { BotAvatar } from '../BotAvatar';
import { useBotStatus } from '../botStatus';
import { BOT_ID, closeReading, setBotUi, useBotUi, type Reading } from './botUi';
import { dayName, formatTime } from './chatTime';
import { firstRest, REST, restAfter, type Rest } from './reading';
import { CHAT_DRAFT, unpackPaste, useDraft } from './draft';
import { useBotEscape } from './useBotEscape';

/** At its tallest it ends under the window's own strip, whose buttons stay in reach. */
const TOP_PX = 52;

/**
 * A text opened to read: a sheet that comes up from behind the field, so
 * you can answer while you read. Its top drags between two heights and down to
 * close.
 */
export function ReadingSheet() {
  const { reading } = useBotUi();
  return (
    <AnimatePresence>{reading && <Sheet key={reading.text} reading={reading} />}</AnimatePresence>
  );
}

function Sheet({ reading }: { reading: Reading }) {
  const { text, message } = reading;
  const writer = useWriter(message);
  const place = useRef<HTMLDivElement>(null);
  const sheet = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const still = prefersReducedMotion();
  const { phone } = useViewportLayout();
  // Half of a phone's chat leaves no room to read in.
  const [rest, setRest] = useState<Rest>(() => (phone ? 'tall' : firstRest(text)));
  const above = useMotionValue<number>(REST[rest]);
  const marginTop = useTransform(above, (share) => `max(${String(TOP_PX)}px, ${String(share)}cqh)`);
  useScrolling(scrollRef);
  useBotEscape(closeReading);

  // It takes the focus, so the keys scroll it, and hands it back unless you went on to write.
  const [opener] = useState(() => document.activeElement);
  const present = useIsPresent();
  useEffect(() => {
    if (present) {
      scrollRef.current?.focus({ preventScroll: true });
      return;
    }
    const { activeElement } = document;
    const elsewhere = activeElement !== document.body && !sheet.current?.contains(activeElement);
    if (!elsewhere && opener instanceof HTMLElement) opener.focus({ preventScroll: true });
  }, [present, opener]);

  const settle = (next: Rest) => {
    setRest(next);
    void animate(above, REST[next], still ? { duration: 0 } : SPRING.panel);
  };

  const drag = useRef({ from: 0, height: 1 });
  const onPanStart = () => {
    if (!place.current || !sheet.current) return;
    above.stop();
    const height = place.current.clientHeight;
    drag.current = { from: (sheet.current.offsetTop / height) * 100, height };
  };
  const onPan = (_: PointerEvent, { offset }: PanInfo) => {
    const { from, height } = drag.current;
    above.set(from + (offset.y / height) * 100);
  };
  const onPanEnd = (_: PointerEvent, { velocity }: PanInfo) => {
    const next = restAfter(above.get(), (velocity.y / drag.current.height) * 100);
    if (next) settle(next);
    else closeReading();
  };

  return (
    <div ref={place} className="bot-sheet-place">
      <motion.div
        aria-hidden="true"
        initial={{ opacity: 0 }}
        animate={{ opacity: 1, transition: TRANSITION.move }}
        exit={{ opacity: 0, pointerEvents: 'none', transition: TRANSITION.move }}
        className="absolute inset-0 bg-bg/60"
        onClick={closeReading}
      />
      <motion.div
        ref={sheet}
        role="dialog"
        aria-label={message ? `Message from ${writer ?? 'you'}` : 'Pasted text'}
        initial={still ? { opacity: 0 } : { y: '100%' }}
        animate={still ? { opacity: 1 } : { y: 0 }}
        exit={still ? { opacity: 0 } : { y: '100%' }}
        // Going, it is out of your way sooner than it came.
        transition={present ? SPRING.panel : { ...SPRING.panel, stiffness: 520 }}
        style={{ marginTop }}
        className="bot-sheet bg-surface shadow-lg"
      >
        <div className="flex min-h-0 flex-col">
          <div className="relative shrink-0 select-none">
            {/* Under the buttons, so a drag never starts on one and presses it. */}
            <motion.div
              onPanStart={onPanStart}
              onPan={onPan}
              onPanEnd={onPanEnd}
              className="absolute inset-0 cursor-grab touch-none active:cursor-grabbing"
            >
              <button
                type="button"
                aria-label={rest === 'tall' ? 'Make it shorter' : 'Make it taller'}
                onClick={() => {
                  // Letting go of a drag clicks it too, with the sheet still on its way.
                  if (above.get() === REST[rest]) settle(rest === 'tall' ? 'half' : 'tall');
                }}
                className="bot-sheet-grip absolute inset-x-0 top-0 mx-auto flex h-control-sm w-24 cursor-grab justify-center rounded-md pt-2 active:cursor-grabbing"
              >
                <span className="h-1 w-9 rounded-full transition-colors duration-quick ease-out" />
              </button>
            </motion.div>
            <div className="bot-gutter pointer-events-none relative flex items-center gap-3 pb-3 pt-6">
              <SheetTitle reading={reading} />
              <SheetActions reading={reading} />
            </div>
          </div>
          <div className="relative min-h-0 flex-1">
            <div
              ref={scrollRef}
              tabIndex={0}
              className="bot-gutter scrollbar-while-scrolling h-full overflow-y-auto overscroll-contain pb-8 pt-1 outline-none"
            >
              {message ? (
                <Markdown authored={message.kind === 'user'} allowGeneratedContent={false}>
                  {text}
                </Markdown>
              ) : (
                <p className="whitespace-pre-wrap break-words font-mono text-code text-secondary">
                  {text}
                </p>
              )}
            </div>
            <ScrollEdgeFade scrollRef={scrollRef} color="var(--surface)" size="1.5rem" />
          </div>
        </div>
      </motion.div>
    </div>
  );
}

/** Who wrote it, unless you did. */
function useWriter(message: Reading['message']): string | undefined {
  const { name } = useBotStatus();
  if (message?.kind === 'teammate') return message.teammate.name;
  return message?.kind === 'bot' ? name : undefined;
}

/** Whose words they are and from when. */
function SheetTitle({ reading: { text, message } }: { reading: Reading }) {
  const { look, mood } = useBotStatus();
  const title = useWriter(message) ?? (message ? 'You' : 'Pasted text');
  return (
    <>
      {message?.kind === 'teammate' && <TeammateFace look={message.teammate.look} size={32} />}
      {message?.kind === 'bot' && (
        <BotAvatar look={look} mood={mood} size={32} badge={false} botId={BOT_ID} />
      )}
      <div className="min-w-0 flex-1">
        <p className="truncate text-body-strong text-primary">{title}</p>
        <p className="truncate text-caption tabular-nums text-muted">
          {message ? `${dayName(message.at)} ${formatTime(message.at)}` : lineCountLabel(text)}
        </p>
      </div>
    </>
  );
}

function SheetActions({ reading: { text, message, pasteId } }: { reading: Reading }) {
  const { copied, copy } = useCopiedFlash();
  return (
    <div className="pointer-events-auto flex shrink-0 items-center gap-3 can-hover:gap-1">
      {pasteId && <MoveToMessage pasteId={pasteId} text={text} />}
      {message && (
        <Tooltip label="Reply">
          <Button
            variant="ghost"
            size="sm"
            icon={CornerDownLeft}
            aria-label="Reply"
            className="touch-target"
            onClick={() => {
              setBotUi({ replyTo: message.id });
            }}
          />
        </Tooltip>
      )}
      <Tooltip label={copied ? 'Copied' : 'Copy'}>
        <Button
          variant="ghost"
          size="sm"
          icon={copied ? CircleCheckFilled : Copy}
          aria-label={copied ? 'Copied' : 'Copy'}
          className="touch-target"
          onClick={() => {
            copy(text);
          }}
        />
      </Tooltip>
      <Button
        variant="ghost"
        size="sm"
        icon={X}
        aria-label="Close"
        className="touch-target"
        onClick={closeReading}
      />
    </div>
  );
}

/** Moved, removed or sent, a paste that has left what you are writing closes its sheet. */
function MoveToMessage({ pasteId, text }: { pasteId: string; text: string }) {
  const { pasted } = useDraft(CHAT_DRAFT);
  const isThere = pasted.some(({ id }) => id === pasteId);
  useEffect(() => {
    if (!isThere) closeReading();
  }, [isThere]);
  return (
    <Button
      variant="ghost"
      size="sm"
      className="touch-target"
      onClick={() => {
        unpackPaste(CHAT_DRAFT, { id: pasteId, text });
      }}
    >
      Move to message
    </Button>
  );
}
