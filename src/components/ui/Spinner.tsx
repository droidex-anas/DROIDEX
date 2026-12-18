import type { CSSProperties, HTMLAttributes } from 'react';
import { Spinner as SpinnerIcon } from '@droidex/icons';
import { cn } from './cn';

export interface SpinnerProps extends HTMLAttributes<HTMLSpanElement> {
  size?: number;
}

// Chromium does not composite CSS transform animations directly on <svg>
// elements; rotating an HTML wrapper keeps spin animations on the compositor.
export function Spinner({
  size,
  className,
  style,
  'aria-label': ariaLabel,
  'aria-hidden': ariaHidden,
  ...rest
}: SpinnerProps) {
  const mergedStyle: CSSProperties | undefined =
    size !== undefined ? { width: size, height: size, ...style } : style;
  const animated = typeof className === 'string' && className.includes('animate-spin');

  return (
    <span
      className={cn(
        'inline-flex shrink-0 items-center justify-center motion-reduce:animate-none',
        animated && 'motion-safe:will-change-transform',
        className,
      )}
      style={mergedStyle}
      role={ariaLabel ? 'img' : undefined}
      aria-label={ariaLabel}
      aria-hidden={ariaLabel ? ariaHidden : (ariaHidden ?? true)}
      {...rest}
    >
      <SpinnerIcon aria-hidden="true" className="block size-full" />
    </span>
  );
}
