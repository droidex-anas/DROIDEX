import { useEffect, useRef } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { Check, ListFilter } from '@droidex/icons';
import type { CategoryOption, ModelCategory } from './modelCategories';
import { TRANSITION } from '../lib/motion';

const ACCENT = 'var(--accent)';

// The model popover's category filter: a button beside the search bar that
// opens the catalog counts per category. Controlled — the popover owns open
// state so its global arrow-key handler can yield while the dropdown is up;
// the filter owns its outside-click dismissal.
export default function ModelCategoryFilter({
  options,
  selected,
  open,
  onOpenChange,
  onSelect,
}: {
  options: CategoryOption[];
  selected: ModelCategory | 'all';
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSelect: (next: ModelCategory | 'all') => void;
}) {
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) onOpenChange(false);
    };
    window.addEventListener('mousedown', onDown);
    return () => {
      window.removeEventListener('mousedown', onDown);
    };
  }, [open, onOpenChange]);

  const filtered = selected !== 'all';

  return (
    <div className="relative shrink-0" ref={rootRef}>
      <button
        type="button"
        onClick={() => {
          onOpenChange(!open);
        }}
        aria-label="Filter models by category"
        title="Filter models by category"
        aria-expanded={open}
        className={`relative flex h-8 w-8 items-center justify-center rounded-md transition-colors ${
          open
            ? 'bg-active text-primary dark:bg-surface'
            : 'bg-field hover:bg-active dark:bg-bg/50 dark:hover:bg-surface/60 hover:text-primary'
        } ${filtered ? 'text-primary' : 'text-muted'}`}
      >
        <ListFilter className="h-4 w-4" strokeWidth={1.5} />
        {filtered && (
          <span
            className="absolute right-1.5 top-1.5 h-1.5 w-1.5 rounded-full"
            style={{ backgroundColor: ACCENT }}
          />
        )}
      </button>

      <AnimatePresence>
        {open && (
          <motion.div
            initial={{ opacity: 0, y: -4 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, transition: TRANSITION.close }}
            transition={TRANSITION.open}
            className="absolute right-0 top-full z-50 mt-1.5 w-44 overflow-hidden rounded-lg bg-raised p-1.5 shadow-lg"
          >
            {options.map((option) => {
              const on = option.value === selected;
              return (
                <button
                  key={option.value}
                  type="button"
                  onClick={() => {
                    onSelect(option.value);
                    onOpenChange(false);
                  }}
                  className={`flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-body transition-colors ${
                    on
                      ? 'bg-active text-primary dark:bg-surface'
                      : 'text-secondary hover:bg-elevated dark:hover:bg-surface/60'
                  }`}
                >
                  <span className="flex h-3.5 w-3.5 shrink-0 items-center justify-center">
                    {on && (
                      <Check className="h-3 w-3" style={{ color: ACCENT }} strokeWidth={3.5} />
                    )}
                  </span>
                  <span className="flex-1">{option.label}</span>
                  <span className="text-caption tabular-nums text-muted">{option.count}</span>
                </button>
              );
            })}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
