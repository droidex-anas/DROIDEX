import { useRef, useState } from 'react';
import { ChevronDown, Search, X } from '@droidex/icons';
import type { ArtifactSortBy } from '@droidex/protocol';
import { Button } from '../../components/ui/Button';
import { Input } from '../../components/ui/Field';
import { Menu } from '../../components/ui/Menu';

const SORT_OPTIONS: { value: ArtifactSortBy; label: string; title: string }[] = [
  { value: 'recent', label: 'Recently updated', title: 'Recent files' },
  { value: 'oldest', label: 'Oldest first', title: 'Oldest files' },
  { value: 'name', label: 'Name', title: 'Files by name' },
  { value: 'size', label: 'Largest first', title: 'Largest files' },
];

/** The list's heading, which names its order and opens the choices of one. */
export function SortTitle({
  title,
  sortBy,
  onChange,
}: {
  /** What the list holds when that is not simply the files in this order. */
  title?: string;
  sortBy: ArtifactSortBy;
  onChange: (sortBy: ArtifactSortBy) => void;
}) {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  return (
    <h2 className="min-w-0">
      <button
        ref={triggerRef}
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        title="Sort files"
        onClick={() => {
          setOpen((value) => !value);
        }}
        className="-ml-2 flex h-control-md items-center gap-1.5 rounded-md px-2 text-subheading text-primary transition-colors duration-quick hover:bg-elevated aria-expanded:bg-elevated"
      >
        {title ?? SORT_OPTIONS.find((option) => option.value === sortBy)?.title}
        <ChevronDown className="size-icon-sm text-muted" aria-hidden="true" />
      </button>
      <Menu
        open={open}
        onClose={() => {
          setOpen(false);
        }}
        anchorRef={triggerRef}
        label="Sort files"
        width={200}
      >
        {SORT_OPTIONS.map((option) => (
          <Menu.Item
            key={option.value}
            checked={option.value === sortBy}
            onSelect={() => {
              onChange(option.value);
            }}
          >
            {option.label}
          </Menu.Item>
        ))}
      </Menu>
    </h2>
  );
}

export function SearchField({
  label,
  placeholder,
  value,
  onChange,
}: {
  label: string;
  placeholder: string;
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <div className="min-w-48 max-w-80 flex-1">
      <Input
        variant="compact"
        aria-label={label}
        value={value}
        onChange={(event) => {
          onChange(event.target.value);
        }}
        onKeyDown={(event) => {
          if (event.key !== 'Escape' || !value) return;
          event.stopPropagation();
          onChange('');
        }}
        placeholder={placeholder}
        leading={<Search className="mr-2 size-icon-sm" aria-hidden="true" />}
        actions={
          value ? (
            <Button
              variant="ghost"
              size="sm"
              icon={X}
              aria-label="Clear search"
              onClick={() => {
                onChange('');
              }}
            />
          ) : undefined
        }
      />
    </div>
  );
}
