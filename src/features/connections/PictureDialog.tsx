import { useLayoutEffect, useRef, type ReactNode, type RefObject } from 'react';
import { motion } from 'framer-motion';
import { X } from '@droidex/icons';
import { Button } from '../../components/ui/Button';
import { Dialog, DialogTitle } from '../../components/ui/Dialog';
import { TRANSITION } from '../../lib/motion';

/** One step at a time under one picture, which stays and changes with them: a title, a line, one thing to do. */
export function PictureDialog({
  picture,
  step,
  isBusy = false,
  initialFocusRef,
  onClose,
  children,
}: {
  picture: ReactNode;
  step: string;
  /** Work is under way that closing can't take back. */
  isBusy?: boolean;
  /** Takes the focus on open. Otherwise the first control does. */
  initialFocusRef?: RefObject<HTMLElement | null>;
  onClose: () => void;
  children: ReactNode;
}) {
  return (
    <Dialog
      size="form"
      step={step}
      dismissible={!isBusy}
      initialFocusRef={initialFocusRef}
      onClose={onClose}
    >
      <div className="no-scrollbar relative -m-6 min-h-0 overflow-y-auto rounded-lg">
        {picture}
        <motion.div
          key={step}
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          transition={TRANSITION.move}
          className="flex flex-col items-center px-12 pb-8 pt-6 text-center"
        >
          {children}
        </motion.div>
        {/* Button sets its own `relative`, so the wrapper does the positioning. */}
        <div className="absolute right-3 top-3 z-10">
          <Button size="sm" icon={X} aria-label="Close" disabled={isBusy} onClick={onClose} />
        </div>
      </div>
    </Dialog>
  );
}

/** What a step says. Where nothing is to be typed it takes the focus, so a stray key presses no button. */
export function PictureWords({
  title,
  takesFocus = false,
  children,
}: {
  title: string;
  takesFocus?: boolean;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (takesFocus) ref.current?.focus({ preventScroll: true });
  }, [takesFocus]);
  return (
    <div ref={ref} tabIndex={-1} className="max-w-full outline-none">
      <DialogTitle className="[overflow-wrap:anywhere]">{title}</DialogTitle>
      <p className="mx-auto mt-2 max-w-sm text-balance text-body text-secondary">{children}</p>
    </div>
  );
}
