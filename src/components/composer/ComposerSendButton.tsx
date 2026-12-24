import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';
import { ArrowUp, Square } from '@droidex/icons';
import { Spinner } from '../ui/Spinner';
import { Button } from '../ui/Button';
import { TRANSITION } from '../../lib/motion';

export function ComposerSendButton({
  starting,
  live,
  hasContent,
  disabled,
  title,
  enterSteers,
  hintOpen,
  parked = false,
  onHintOpenChange,
  onSend,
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
  onHintOpenChange: (open: boolean) => void;
  onSend: () => void;
  onStop: () => void;
}) {
  const reducedMotion = useReducedMotion();
  // Parked (slid offstage for the voice twin) drops the button from focus and
  // the a11y tree while it stays mounted for the transform swap.
  const parkedProps: { tabIndex?: number; 'aria-hidden'?: boolean } = parked
    ? { tabIndex: -1, 'aria-hidden': true }
    : {};
  if (starting) {
    return (
      <Button
        variant="primary"
        shape="round"
        motion="opacity"
        busy
        title="Starting turn"
        aria-label="Starting turn"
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
        {...parkedProps}
      />
    );
  }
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
  const showHint = hintOpen && !parked && !disabled;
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
        variant="primary"
        shape="round"
        motion="opacity"
        onClick={onSend}
        disabled={disabled || (!live && !hasContent)}
        title={disabled ? title : undefined}
        aria-label={live ? (enterSteers ? 'Steer' : 'Queue prompt') : 'Send prompt'}
        icon={<ArrowUp className="size-icon-md" />}
        {...parkedProps}
      />
    </div>
  );
}
