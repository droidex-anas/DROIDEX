import { useRef } from 'react';
import { ListFilter } from '@droidex/icons';
import type { CategoryOption, ModelCategory } from './modelCategories';
import { cn } from './ui/cn';
import { Menu } from './ui/Menu';

const ACCENT = 'var(--accent)';

// The model popover's category filter: a button beside the search bar that
// opens the catalog counts per category. Controlled — the popover owns open
// state so its global arrow-key handler can yield while the menu is up.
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
  const buttonRef = useRef<HTMLButtonElement>(null);
  const filtered = selected !== 'all';

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        onClick={() => {
          onOpenChange(!open);
        }}
        aria-label="Filter models by category"
        title="Filter models by category"
        aria-haspopup="menu"
        aria-expanded={open}
        className={`relative flex h-8 w-8 shrink-0 items-center justify-center rounded-md transition-colors ${
          open
            ? 'bg-active text-primary dark:bg-surface'
            : 'bg-field hover:bg-active dark:bg-bg/50 dark:hover:bg-surface/60 hover:text-primary'
        } ${filtered ? 'text-primary' : 'text-muted'}`}
      >
        <ListFilter className="size-icon-md" strokeWidth={1.5} />
        {filtered && (
          <span
            className="absolute right-1.5 top-1.5 h-1.5 w-1.5 rounded-full"
            style={{ backgroundColor: ACCENT }}
          />
        )}
      </button>

      <Menu
        open={open}
        onClose={() => {
          onOpenChange(false);
        }}
        anchorRef={buttonRef}
        label="Filter models by category"
        placement="bottom-end"
      >
        {options.map((option) => {
          const on = option.value === selected;
          return (
            <Menu.Item
              key={option.value}
              checked={on}
              onSelect={() => {
                onSelect(option.value);
              }}
            >
              <span className={cn('flex-1', !on && 'text-secondary')}>{option.label}</span>
              <Menu.Meta>{option.count}</Menu.Meta>
            </Menu.Item>
          );
        })}
      </Menu>
    </>
  );
}
