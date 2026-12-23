import { useEffect, useState, type ReactNode } from 'react';
import { ChevronDown } from '@droidex/icons';

// The fold affordance that goes with Collapse: one chevron, one rotation.
export function FoldChevron({ open }: { open: boolean }) {
  return (
    <ChevronDown
      aria-hidden="true"
      className={`size-icon-sm shrink-0 text-muted transition-transform duration-fast ease-smooth-out group-hover:text-secondary motion-reduce:transition-none ${
        open ? '' : '-rotate-90'
      }`}
    />
  );
}

// One owner of fold motion: sections, groups and cards all animate the same way.
//
// The panel is the shared `.expand-rows` fold (src/index.css), which animates
// `grid-template-rows` from 0fr to 1fr and lets the browser size the row from
// the content instead of us measuring a pixel height.
// That is what keeps the fold from jumping on the first frame or overshooting
// when the content reflows (markdown, images, diff hunks) mid-transition.
// Content stays unmounted until the first expand, so a fold never
// pays for what it has not shown.
export function Collapse({ open, children }: { open: boolean; children: ReactNode }) {
  const [mounted, setMounted] = useState(open);
  useEffect(() => {
    if (open) setMounted(true);
  }, [open]);

  return (
    <div className="expand-rows" data-open={open || undefined}>
      {/* The row can only shrink below its content when the child both hides
          overflow and allows a zero minimum height. */}
      <div
        inert={!open}
        className={`min-h-0 overflow-hidden transition-opacity duration-150 ease-out motion-reduce:transition-none ${
          open ? 'opacity-100' : 'opacity-0'
        }`}
      >
        {mounted ? children : null}
      </div>
    </div>
  );
}
