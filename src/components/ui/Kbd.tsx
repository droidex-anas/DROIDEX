import type { HTMLAttributes } from 'react';
import { cn } from './cn';

/** For a key drawn outside React, such as in the composer's editor. */
export const KBD_CLASS =
  'shrink-0 rounded-sm bg-bg/70 px-1.5 font-sans text-caption tabular-nums text-secondary';

// A key or chord in Mac glyphs (⌘ ⇧ ⌥ ⌃ ↩), set in a small chip: at the end of
// a menu item, in a hint line, or inside a sentence.
export function Kbd({ className, ...rest }: HTMLAttributes<HTMLElement>) {
  return <kbd {...rest} className={cn(KBD_CLASS, className)} />;
}
