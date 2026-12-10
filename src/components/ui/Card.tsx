import type { HTMLAttributes } from 'react';
import { cn } from './cn';

const ELEVATION = {
  flat: undefined,
  resting: 'shadow-sm',
  floating: 'shadow-lg',
} as const;

interface CardProps extends HTMLAttributes<HTMLElement> {
  /** A `section`, `article` or `li` when the card is a landmark or an item of its own. */
  as?: 'div' | 'section' | 'article' | 'li';
  /** Pads the content with `space-4`. Leave it off when the rows inside pad themselves. */
  padded?: boolean;
  /** `resting` on a page, `floating` over the content beneath it, `flat` among
   *  the transcript's rows, where tone alone sets it off. */
  elevation?: keyof typeof ELEVATION;
}

// A rounded surface that sets a block off the canvas (components/Card.md). The
// quiet shadow gives it an edge in the light theme, where the tone step from
// `bg` is too small to see; only a card that floats over other content takes
// the deep one.
export function Card({
  as: Element = 'div',
  padded = false,
  elevation = 'resting',
  className,
  ...rest
}: CardProps) {
  return (
    <Element
      {...rest}
      className={cn(
        'overflow-hidden rounded-xl bg-surface',
        padded && 'p-4',
        ELEVATION[elevation],
        className,
      )}
    />
  );
}
