import { useRef, useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';
import { ArrowUp, Square } from '@droidex/icons';
import { Spinner } from '../ui/Spinner';
import { Button } from '../ui/Button';
import { Menu } from '../ui/Menu';
import { cn } from '../ui/cn';
import { useLongPress } from '../../hooks/useLongPress';
import { TRANSITION } from '../../lib/motion';
import type { SubmitMode } from './submitComposerPrompt';

// What each way of sending while the agent works does, for touch, where no ⌘⏎ says it.
const SUBMIT_MODE_COPY: Record<SubmitMode, { label: string; description: string }> = {
  steer: { label: 'Steer now', description: 'Hands it to the agent at its next step.' },
  queue: {
    label: 'Queue for after this turn',
    description: 'Sends it once the current turn ends.',
  },
};

const SUBMIT_MODES: SubmitMode[] = ['steer', 'queue'];

/**
 * Stop, beside a draft's Send while a turn runs, on touch, where no Escape key
 * stops it: the action slot lays the two out side by side.
 */
export function StopBesideSend({ onStop }: { onStop: () => void }) {
  return (
    <Button
      variant="ghost"
      shape="round"
      motion="opacity"
      onClick={onStop}
      aria-label="Stop turn"
      icon={<Square className="size-icon-sm text-primary" fill="currentColor" strokeWidth={0} />}
      className="touch-target bg-active"
    />
  );
}

export function ComposerSendButton({
  starting,
  live,
  hasContent,
  disabled,
  title,
  enterSteers,
  hintOpen,
  parked = false,
  accented,
  touch,
  onHintOpenChange,
  onSend,
  onSubmitMode,
  onStop,
}: {
  starting: boolean;
  live: boolean;
  hasContent: boolean;
  disabled: boolean;
  title: string | undefined;
  enterSteers: boolean;
  hintOpen: boolean;
  // The action slot keeps this mounted while it is slid offstage (empty idle
  // draft shows the voice twin instead); parked removes it from focus.
  parked?: boolean;
  /** In the colour the chat around it set as its accent. */
  accented: boolean;
  /** No hover and no keyboard: no key hint, and a long press on Send offers
   * steering or queueing while a turn runs. */
  touch: boolean;
  onHintOpenChange: (open: boolean) => void;
  onSend: () => void;
  /** Sends the draft one way or the other while a turn runs. */
  onSubmitMode: (mode: SubmitMode) => void;
  onStop: () => void;
}) {
  const reducedMotion = useReducedMotion();
  const sendRef = useRef<HTMLButtonElement>(null);
  const [modeMenuOpen, setModeMenuOpen] = useState(false);
  const longPress = useLongPress(() => {
    setModeMenuOpen(true);
  });
  // Parked (slid offstage for the voice twin) drops the button from focus and
  // the a11y tree while it stays mounted for the transform swap.
  const parkedProps: { tabIndex?: number; 'aria-hidden'?: boolean } = parked
    ? { tabIndex: -1, 'aria-hidden': true }
    : {};
  const accent = accented ? 'bot-accent-fill' : undefined;
  if (starting) {
    return (
      <Button
        variant="primary"
        shape="round"
        motion="opacity"
        busy
        title="Starting turn"
        aria-label="Starting turn"
        className={accent}
        icon={<Spinner className="size-icon-md motion-safe:animate-spin-slow" />}
        {...parkedProps}
      />
    );
  }
  if (live && !hasContent) {
    return (
      <Button
        variant="primary"
        shape="round"
        motion="opacity"
        onClick={onStop}
        title="Working — click to stop"
        aria-label="Stop turn"
        icon={<Square className="size-icon-sm" fill="currentColor" strokeWidth={0} />}
        className={cn('touch-target', accent)}
        {...parkedProps}
      />
    );
  }
  const offersModes = touch && live && !disabled && !parked;
  const setHint = (open: boolean) => () => {
    onHintOpenChange(open);
  };
  // The keys this button stands for: send and newline at rest, and while a turn
  // runs the Enter setting's pair of steer and queue. A disabled button keeps
  // its title, which says why.
  const hintRows = live
    ? [
        { label: enterSteers ? 'Steer' : 'Queue', keys: ['⏎'] },
        { label: enterSteers ? 'Queue' : 'Steer', keys: ['⌘', '⏎'] },
      ]
    : [
        { label: 'Send', keys: ['⏎'] },
        { label: 'New line', keys: ['⇧', '⏎'] },
      ];
  // The hint names keys, which touch has none of; a tap would only flash it.
  const showHint = hintOpen && !parked && !disabled && !touch;
  return (
    // Keyboard users reach the send button by tab, never by pointer, so focus
    // opens the same hint that hover does.
    <div
      data-tooltip={disabled ? undefined : ''}
      className="relative shrink-0"
      onMouseEnter={setHint(true)}
      onMouseLeave={setHint(false)}
      onFocus={setHint(true)}
      onBlur={setHint(false)}
    >
      <AnimatePresence>
        {showHint && (
          <motion.div
            initial={reducedMotion ? false : { opacity: 0, y: 4 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, transition: TRANSITION.close }}
            transition={reducedMotion ? { duration: 0 } : TRANSITION.open}
            className="absolute bottom-full right-0 z-popover mb-2 flex flex-col whitespace-nowrap rounded-lg bg-raised p-1.5 shadow-lg"
          >
            {hintRows.map((row) => (
              <div
                key={row.label}
                className="flex items-center justify-between gap-3 rounded-md px-2 py-1.5 text-body text-primary"
              >
                <span>{row.label}</span>
                <span className="flex items-center gap-1 rounded-md bg-bg/70 px-1.5 text-caption text-secondary">
                  {row.keys.map((key) => (
                    <kbd key={key} className="font-sans leading-none">
                      {key}
                    </kbd>
                  ))}
                </span>
              </div>
            ))}
          </motion.div>
        )}
      </AnimatePresence>
      <Button
        ref={sendRef}
        variant="primary"
        shape="round"
        motion="opacity"
        onClick={onSend}
        disabled={disabled || (!live && !hasContent)}
        title={disabled ? title : undefined}
        aria-label={live ? (enterSteers ? 'Steer' : 'Queue prompt') : 'Send prompt'}
        aria-haspopup={offersModes ? 'menu' : undefined}
        icon={<ArrowUp className="size-icon-md" />}
        className={cn('touch-target', accent)}
        {...(offersModes ? longPress : {})}
        {...parkedProps}
      />
      <Menu
        open={modeMenuOpen && offersModes}
        onClose={() => {
          setModeMenuOpen(false);
        }}
        anchorRef={sendRef}
        label="Send while working"
        placement="top-end"
        width={280}
      >
        <Menu.Label>Send while working</Menu.Label>
        {SUBMIT_MODES.map((mode) => (
          <Menu.Item
            key={mode}
            onSelect={() => {
              onSubmitMode(mode);
            }}
          >
            <span className="min-w-0 flex-1">
              <span className="block">{SUBMIT_MODE_COPY[mode].label}</span>
              <Menu.Description>{SUBMIT_MODE_COPY[mode].description}</Menu.Description>
            </span>
          </Menu.Item>
        ))}
      </Menu>
    </div>
  );
}
