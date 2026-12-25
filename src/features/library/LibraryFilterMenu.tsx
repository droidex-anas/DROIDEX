import { useRef, useState } from 'react';
import { ListFilter, X } from '@droidex/icons';
import { CountBadge } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { Menu } from '../../components/ui/Menu';
import { Picker, usePicker } from '../../components/ui/Picker';
import { Popover } from '../../components/ui/Popover';

// Below this many choices a search field is more to read than the list.
const SEARCH_FROM = 10;

/** One question the list can be narrowed by; a chosen option chosen again clears it. */
export interface LibraryFilter {
  label: string;
  options: readonly { value: string; label: string; count?: number }[];
  /** The chosen option, or '' for none. */
  value: string;
  onChange: (value: string) => void;
}

function chosenOption(filter: LibraryFilter) {
  return filter.options.find((option) => option.value === filter.value);
}

/** The Filter button with everything the list can be narrowed by in one menu,
 * and what it is narrowed by now as removable chips beside it. */
export function LibraryFilterMenu({ filters }: { filters: readonly LibraryFilter[] }) {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const offered = filters.filter((filter) => filter.options.length > 0);
  const chosen = offered.flatMap((filter) => {
    const option = chosenOption(filter);
    return option ? [{ filter, option }] : [];
  });
  if (offered.length === 0) return null;

  return (
    <>
      {chosen.map(({ filter, option }) => (
        <button
          key={filter.label}
          type="button"
          aria-label={`Clear ${option.label} filter`}
          onClick={() => {
            filter.onChange('');
            triggerRef.current?.focus();
          }}
          className="inline-flex h-control-sm min-w-0 max-w-48 select-none items-center gap-1 rounded-md bg-elevated px-2 text-label text-secondary transition-colors duration-quick hover:bg-active hover:text-primary"
        >
          <span className="truncate">{option.label}</span>
          <X className="size-3 shrink-0 text-muted" aria-hidden="true" />
        </button>
      ))}
      <Button
        ref={triggerRef}
        variant="ghost"
        icon={ListFilter}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => {
          setOpen((value) => !value);
        }}
      >
        Filter
        {chosen.length > 0 ? (
          <CountBadge size="sm" className="ml-1.5">
            {chosen.length}
          </CountBadge>
        ) : null}
      </Button>
      <Popover
        open={open}
        onClose={() => {
          setOpen(false);
        }}
        anchorRef={triggerRef}
        label="Filter the Library"
        // A pick adds a count to the button, which widens it to the left.
        placement="bottom-end"
        width={260}
      >
        <FilterList filters={offered} />
      </Popover>
    </>
  );
}

// Stays open as choices are made, so several can be set in one visit.
function FilterList({ filters }: { filters: readonly LibraryFilter[] }) {
  const [query, setQuery] = useState('');
  const needle = query.trim().toLowerCase();
  const groups = filters
    .map((filter) => ({
      filter,
      options: filter.options.filter((option) => option.label.toLowerCase().includes(needle)),
    }))
    .filter((group) => group.options.length > 0);
  const keys = groups.flatMap(({ filter, options }) =>
    options.map((option) => `${filter.label}:${option.value}`),
  );
  const picker = usePicker(keys.length, 0, keys);
  const searchable =
    filters.reduce((total, filter) => total + filter.options.length, 0) >= SEARCH_FROM;

  return (
    <Picker state={picker}>
      {searchable && (
        <Picker.Search
          value={query}
          aria-label="Search filters"
          placeholder="Search filters…"
          onChange={(event) => {
            setQuery(event.target.value);
          }}
        />
      )}
      <Picker.List label="Filters" className="max-h-80">
        {groups.length === 0 && <Menu.Note>No filter matches “{query.trim()}”.</Menu.Note>}
        {groups.map(({ filter, options }) => (
          <div key={filter.label} role="group" aria-label={filter.label} className="pb-1.5">
            <Menu.Label>{filter.label}</Menu.Label>
            {options.map((option) => {
              const checked = option.value === filter.value;
              return (
                <Picker.Option
                  key={option.value}
                  index={keys.indexOf(`${filter.label}:${option.value}`)}
                  checked={checked}
                  onSelect={() => {
                    filter.onChange(checked ? '' : option.value);
                  }}
                >
                  <span className="min-w-0 flex-1 truncate">{option.label}</span>
                  {option.count !== undefined && (
                    <Menu.Meta>{option.count.toLocaleString()}</Menu.Meta>
                  )}
                </Picker.Option>
              );
            })}
          </div>
        ))}
      </Picker.List>
    </Picker>
  );
}
