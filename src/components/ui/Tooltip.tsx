import { useRef, type CSSProperties, type ReactNode } from 'react';
import type { Placement } from '@floating-ui/react';
import { cn } from './cn';
import { useTip } from './useTip';

interface TooltipProps {
  label: ReactNode;
  children: ReactNode;
  /** A side, or a side and an edge, such as `right-start` beside a list row. */
  placement?: Placement;
  /** Layout of the wrapper around `children` (shrink, min-width, flex). */
  className?: string;
  /** Offsets of a wrapper the class places over a row, such as a row's hover action. */
  style?: CSSProperties;
  /** Shows nothing for now, keeping the wrapper so the control is not remounted when it shows again. */
  disabled?: boolean;
  /** A card's wrapper stays inline, so a link inside it keeps wrapping with the text around it. */
  variant?: 'label' | 'card';
}

// Wraps one control and describes it on hover or keyboard focus.
export function Tooltip({
  label,
  children,
  placement = 'top',
  className = 'shrink-0',
  style,
  disabled = false,
  variant = 'label',
}: TooltipProps) {
  const anchorRef = useRef<HTMLSpanElement>(null);
  const { layer, show, scheduleShow, scheduleHide, close } = useTip({
    label,
    anchorRef,
    placement,
    disabled,
    variant,
  });
  return (
    <>
      <span
        ref={anchorRef}
        data-tooltip=""
        className={cn(variant === 'label' && 'inline-flex', className)}
        style={style}
        onMouseEnter={scheduleShow}
        onMouseLeave={scheduleHide}
        onPointerDownCapture={close}
        onFocusCapture={(event) => {
          // A click focuses too; only keyboard focus shows it, and at once.
          if (event.target.matches(':focus-visible')) show();
        }}
        onBlurCapture={close}
      >
        {children}
      </span>
      {layer}
    </>
  );
}
