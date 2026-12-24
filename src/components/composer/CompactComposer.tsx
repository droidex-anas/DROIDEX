import { useEffect, useLayoutEffect, useRef, type ReactNode, type RefObject } from 'react';
import { ArrowUp } from '@droidex/icons';
import { Button } from '../ui/Button';

function fitToContent(el: HTMLTextAreaElement, maxHeight: number) {
  el.style.height = 'auto';
  const nextHeight = Math.min(el.scrollHeight, maxHeight);
  el.style.height = `${String(nextHeight)}px`;
  el.style.overflowY = el.scrollHeight > maxHeight ? 'auto' : 'hidden';
}

/* The small composer the side chat and the design prompt box share: a
   textarea that grows with its text and a round send button. Enter sends,
   Shift+Enter starts a new line, and keys an IME is using stay the IME's.
   With a leading control (the side chat's harness chip) the text sits above a
   row of controls; without one it folds to a single line beside send. */

export function CompactComposer({
  value,
  onChange,
  onSend,
  canSend,
  placeholder,
  label,
  sendLabel,
  above,
  leading,
  status,
  action,
  autoFocus,
  textareaRef,
  onEscape,
  onBackspaceEmpty,
  maxHeight = 160,
  className = 'bg-elevated shadow-sm',
}: {
  value: string;
  onChange: (value: string) => void;
  onSend: () => void;
  canSend: boolean;
  placeholder: string;
  label: string;
  sendLabel: string;
  /** What the text goes with, over it in the same box. */
  above?: ReactNode;
  leading?: ReactNode;
  // Shown before the action, such as why nothing can be sent right now.
  status?: ReactNode;
  // Takes the send button's place, such as a stop button while a reply runs.
  action?: ReactNode;
  autoFocus?: boolean;
  textareaRef?: RefObject<HTMLTextAreaElement | null>;
  onEscape?: () => void;
  /** Backspace with nothing typed, which can take off what is `above`. */
  onBackspaceEmpty?: () => void;
  /** How tall the text grows before it scrolls. */
  maxHeight?: number;
  // The box's tone and elevation, which differ between a docked and a floating box.
  className?: string;
}) {
  const ownRef = useRef<HTMLTextAreaElement>(null);
  const ref = textareaRef ?? ownRef;

  // Measured before paint, so a new line never shows a frame at the old height.
  useLayoutEffect(() => {
    const el = ref.current;
    if (el) fitToContent(el, maxHeight);
  }, [ref, value, maxHeight]);

  // What it opens with is written on from its end.
  useEffect(() => {
    const el = ref.current;
    if (autoFocus && el) el.setSelectionRange(el.value.length, el.value.length);
  }, [autoFocus, ref]);

  // A box mounted while its container is still opening first measures a
  // narrow, over-wrapped text; refit once the width settles.
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    let lastWidth = el.clientWidth;
    const observer = new ResizeObserver(() => {
      if (el.clientWidth === lastWidth) return;
      lastWidth = el.clientWidth;
      fitToContent(el, maxHeight);
    });
    observer.observe(el);
    return () => {
      observer.disconnect();
    };
  }, [ref, maxHeight]);

  const textarea = (
    <textarea
      ref={ref}
      autoFocus={autoFocus}
      rows={leading ? 2 : 1}
      value={value}
      placeholder={placeholder}
      aria-label={label}
      onChange={(event) => {
        onChange(event.target.value);
      }}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing || event.key === 'Process') return;
        if (event.key === 'Escape' && onEscape) {
          event.preventDefault();
          event.stopPropagation();
          onEscape();
        } else if (event.key === 'Backspace' && value === '') {
          onBackspaceEmpty?.();
        } else if (event.key === 'Enter' && !event.shiftKey) {
          event.preventDefault();
          if (canSend) onSend();
        }
      }}
      className={`block w-full min-w-0 resize-none overflow-x-hidden break-words bg-transparent text-body text-primary placeholder:text-muted focus:outline-none ${
        leading ? 'px-3.5 pt-3' : 'flex-1 py-1'
      }`}
    />
  );

  const trailing = (
    <>
      {status}
      {action ?? (
        <Button
          variant="primary"
          size="sm"
          shape="round"
          motion="opacity"
          onClick={onSend}
          disabled={!canSend}
          aria-label={sendLabel}
          icon={<ArrowUp className="size-icon-sm" />}
        />
      )}
    </>
  );

  return leading ? (
    <div className={`min-w-0 max-w-full rounded-lg ${className}`}>
      {above}
      {textarea}
      <div className="flex items-center gap-2 px-2 pb-2">
        <div className="min-w-0 flex-1">{leading}</div>
        {trailing}
      </div>
    </div>
  ) : (
    <div className={`min-w-0 max-w-full rounded-lg ${className}`}>
      {above}
      <div className="flex items-end gap-2 py-1.5 pl-3.5 pr-1.5">
        {textarea}
        {trailing}
      </div>
    </div>
  );
}
