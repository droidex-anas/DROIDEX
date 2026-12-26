import { useRef, type KeyboardEvent } from 'react';
import { motion, useReducedMotion } from 'framer-motion';
import { Chat, ChatFilled, DesignCanvas, DesignCanvasFilled } from '@droidex/icons';
import { useStoreSelector } from '../../hooks/useStore';
import type { ProductMode } from '../../features/tabs/tabStrip';
import { formatChord } from '../../lib/shortcuts';
import { Tooltip } from '../ui/Tooltip';
import { SPRING } from '../../lib/motion';

const PRODUCTS = [
  { mode: 'chat', label: 'Chat', outline: Chat, filled: ChatFilled },
  { mode: 'design', label: 'Design', outline: DesignCanvas, filled: DesignCanvasFilled },
] as const;

const ARROW_KEYS = new Set(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown']);

const TAG_DELAY_S = 1.5;
const TAG_DRAW_S = 0.8;

/**
 * Design is in beta. Once the home settles, it is marked the way the board
 * marks a selected frame: a selection line draws around it, and where the line
 * closes a tag pops out.
 */
function BetaTag() {
  const reduceMotion = useReducedMotion();
  return (
    // Placed in Design's grid cell, so it covers exactly that choice, with the
    // line drawn 1px inside it. Both end lines are needed: an absolute item's
    // missing line falls back to the track's padding edge. It sits on the
    // track, not the radio, so switching never replays it.
    <span className="pointer-events-none absolute inset-0 col-start-2 col-end-3 row-start-1 row-end-2 p-px">
      {/* Mirrored, so the line starts and closes at the tag's corner. */}
      <svg aria-hidden className="block size-full -scale-x-100 overflow-visible">
        <motion.rect
          width="100%"
          height="100%"
          // The thumb's rounded-md, 1px in.
          rx={7}
          fill="none"
          className="stroke-selection"
          strokeWidth={1.5}
          initial={reduceMotion ? false : { pathLength: 0 }}
          animate={{ pathLength: 1 }}
          transition={{ delay: TAG_DELAY_S, duration: TAG_DRAW_S, ease: [0.65, 0, 0.35, 1] }}
        />
      </svg>
      <motion.span
        className="absolute right-0 top-0 rounded-full bg-selection px-1.5 text-caption font-medium text-on-selection"
        style={{ x: '50%', y: '-50%' }}
        initial={reduceMotion ? false : { opacity: 0, scale: 0.6 }}
        animate={{ opacity: 1, scale: 1 }}
        transition={{
          delay: TAG_DELAY_S + TAG_DRAW_S - 0.1,
          type: 'spring',
          stiffness: 520,
          damping: 26,
        }}
      >
        Beta
      </motion.span>
    </span>
  );
}

/**
 * Chat | Design under a new chat's composer: the product its first prompt
 * starts (spec §4). One track with a thumb that slides to the choice.
 */
export function ProductSwitch({
  product,
  onSwitch,
}: {
  product: ProductMode;
  onSwitch: (mode: ProductMode) => void;
}) {
  const chord = useStoreSelector((current) => current.shortcutBindings.toggleProduct);
  const reduceMotion = useReducedMotion();
  const radios = useRef<Partial<Record<ProductMode, HTMLButtonElement | null>>>({});
  const other: ProductMode = product === 'chat' ? 'design' : 'chat';

  // A radio group moves its selection with the arrows; with two products,
  // every arrow lands on the other one.
  const walk = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!ARROW_KEYS.has(event.key)) return;
    event.preventDefault();
    onSwitch(other);
    radios.current[other]?.focus();
  };

  return (
    <div
      role="radiogroup"
      aria-label="Product"
      onKeyDown={walk}
      className="relative inline-grid grid-cols-2 gap-1 rounded-lg bg-elevated p-1"
    >
      <motion.span
        aria-hidden
        className="absolute inset-y-1 left-0.5 px-0.5"
        // One choice and half the gap either side of it, so sliding a whole
        // slot lands the thumb exactly on the other choice.
        style={{ width: 'calc(50% - 2px)' }}
        initial={false}
        animate={{ x: product === 'design' ? '100%' : '0%' }}
        // A toggle can reverse mid-way, so its thumb keeps its speed (feel.md).
        transition={reduceMotion ? { duration: 0 } : SPRING.press}
      >
        <span className="block size-full rounded-md bg-raised shadow-sm dark:bg-active" />
      </motion.span>
      {PRODUCTS.map(({ mode, label, outline, filled }) => {
        const selected = mode === product;
        const Icon = selected ? filled : outline;
        const radio = (
          <button
            key={mode}
            ref={(node) => {
              radios.current[mode] = node;
            }}
            type="button"
            role="radio"
            aria-checked={selected}
            tabIndex={selected ? 0 : -1}
            // A click keeps the focus where it was, so typing carries on in
            // the prompt; the keyboard still reaches the group with Tab.
            onMouseDown={(event) => {
              event.preventDefault();
            }}
            onClick={() => {
              if (!selected) onSwitch(mode);
            }}
            className={`relative flex min-h-control-sm w-full cursor-pointer items-center justify-center gap-2 rounded-md px-3 py-1 text-label transition-colors duration-150 ${
              selected ? 'text-primary' : 'text-muted hover:text-secondary'
            }`}
          >
            <Icon aria-hidden className="size-icon-sm shrink-0" />
            {label}
          </button>
        );
        return selected ? (
          radio
        ) : (
          <Tooltip key={mode} label={`Switch to ${label} (${formatChord(chord)})`}>
            {radio}
          </Tooltip>
        );
      })}
      <BetaTag />
    </div>
  );
}
