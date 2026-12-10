import type { HTMLAttributes } from 'react';
import { cn } from './cn';

interface CardProps extends HTMLAttributes<HTMLElement> {
  /** A `section`, `article` or `li` when the card is a landmark or an item of its own. */
  as?: 'div' | 'section' | 'article' | 'li';
  /** Pads the content with `space-4`. Leave it off when the rows inside pad themselves. */
  padded?: boolean;
  /** Lifts the card over the content beneath it with `shadow-lg`. */
  floating?: boolean;
}

// A rounded surface that sets a block off the canvas (components/Card.md). The
// tone step from `bg` is its edge; only a card that floats over other content
// takes a shadow.
export function Card({
  as: Element = 'div',
  padded = false,
  floating = false,
  className,
  ...rest
}: CardProps) {
  return (
    <Element
      {...rest}
      className={cn(
        'overflow-hidden rounded-xl bg-surface',
        padded && 'p-4',
        floating && 'shadow-lg',
        className,
      )}
    />
  );
}
