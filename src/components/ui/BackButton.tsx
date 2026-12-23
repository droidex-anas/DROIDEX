import { ArrowLeft } from '@droidex/icons';
import type { Ref } from 'react';
import { Button } from './Button';
import { Tooltip } from './Tooltip';
import { cn } from './cn';

interface BackButtonProps {
  ref?: Ref<HTMLButtonElement>;
  /** Where it leads, as the tip says it: "Back to agents". */
  to?: string;
  /** Shows the place beside the arrow, for a page. A pane names only itself, so its arrow stands alone. */
  named?: boolean;
  /** The key that does the same, for the tip. */
  keys?: string;
  className?: string;
  onClick: () => void;
}

// The one way back out of a detail view (components/BackButton.md).
export function BackButton({ ref, to, named = false, keys, className, onClick }: BackButtonProps) {
  const label = to ? `Back to ${to}` : 'Back';
  const shared = { ref, variant: 'ghost', size: 'sm', icon: ArrowLeft, onClick } as const;
  return (
    <Tooltip label={keys ? `${label} (${keys})` : label} placement="bottom">
      {named ? (
        // Its padding hangs, so the arrow starts on the edge the page shares.
        <Button {...shared} className={cn('-ml-2.5', className)}>
          {to}
        </Button>
      ) : (
        <Button {...shared} className={className} aria-label={label} />
      )}
    </Tooltip>
  );
}
