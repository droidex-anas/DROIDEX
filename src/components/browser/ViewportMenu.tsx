import { useEffect, useRef, useState } from 'react';
import type { BrowserViewport, BrowserViewportMode } from '@droidex/protocol';
import { cn } from '../ui/cn';
import { Menu } from '../ui/Menu';
import { VIEWPORT_LABELS, viewportForMode } from './browserViewport';
import { OVER_PAGE_CHIP } from './overPageChip';

const MODES = Object.keys(VIEWPORT_LABELS) as BrowserViewportMode[];

// The page's size, under the page: Fit follows the pane, a standard size lays
// the page out at that size and draws it scaled to fit. The parent places it;
// at the end of a row its menu opens from its right edge.
export function ViewportMenu({
  mode,
  fitViewport,
  onSelect,
  className,
  menuAlign = 'center',
}: {
  mode: BrowserViewportMode;
  fitViewport: BrowserViewport;
  onSelect: (mode: BrowserViewportMode) => void;
  className: string;
  menuAlign?: 'center' | 'end';
}) {
  const [open, setOpen] = useState(false);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const size = (choice: BrowserViewportMode) => {
    const { width, height } = viewportForMode(choice, fitViewport);
    return `${String(width)} × ${String(height)}`;
  };

  // A click on the page itself lands in its own document, where the menu's
  // outside press cannot see it; it only shows here as the focus moving into
  // the page.
  useEffect(() => {
    if (!open) return;
    const onAway = (e: FocusEvent) => {
      const target = e.target as Node;
      if (menuRef.current?.contains(target) || buttonRef.current?.contains(target)) return;
      setOpen(false);
    };
    window.addEventListener('focusin', onAway);
    return () => {
      window.removeEventListener('focusin', onAway);
    };
  }, [open]);

  return (
    <div className={className}>
      <button
        ref={buttonRef}
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`Page size: ${VIEWPORT_LABELS[mode]}`}
        onClick={() => {
          setOpen((value) => !value);
        }}
        className={`${OVER_PAGE_CHIP} gap-2 px-3 text-label text-muted hover:text-secondary aria-expanded:text-secondary`}
      >
        <span className="tabular-nums text-primary">{size(mode)}</span>
        <span>{VIEWPORT_LABELS[mode]}</span>
      </button>
      <Menu
        ref={menuRef}
        open={open}
        onClose={() => {
          setOpen(false);
        }}
        anchorRef={buttonRef}
        label="Page size"
        placement={menuAlign === 'end' ? 'top-end' : 'top'}
      >
        {MODES.map((choice) => {
          const selected = choice === mode;
          return (
            <Menu.Item
              key={choice}
              checked={selected}
              onSelect={() => {
                if (!selected) onSelect(choice);
              }}
            >
              <span className={cn('flex-1', selected ? 'text-body-strong' : 'text-secondary')}>
                {VIEWPORT_LABELS[choice]}
              </span>
              <Menu.Meta>{size(choice)}</Menu.Meta>
            </Menu.Item>
          );
        })}
      </Menu>
    </div>
  );
}
