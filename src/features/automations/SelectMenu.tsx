import { ChevronDown, type IconComponent } from '@droidex/icons';
import {
  Fragment,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { useStoreSelector } from '../../hooks/useStore';
import { uiSizePx } from '../../lib/theme';
import { Menu } from '../../components/ui/Menu';
import { Picker, usePicker } from '../../components/ui/Picker';
import { Popover } from '../../components/ui/Popover';
import { LARGE_LIST_THRESHOLD, virtualOptionWindow } from './selectVirtualization';

export interface SelectOption<Value extends string = string> {
  value: Value;
  label: string;
  detail?: string;
  keywords?: string;
  danger?: boolean;
  icon?: IconComponent;
}

export function SelectMenu<Value extends string>({
  value,
  options,
  onChange,
  placeholder = 'Select',
  searchable = false,
  disabled = false,
  width = 300,
  ariaLabel,
}: {
  value: Value;
  options: readonly SelectOption<Value>[];
  onChange: (value: Value) => void;
  placeholder?: string;
  searchable?: boolean;
  disabled?: boolean;
  width?: number;
  ariaLabel?: string;
}) {
  const [open, setOpen] = useState(false);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const selected = options.find((option) => option.value === value);
  const label = ariaLabel ?? placeholder;

  const close = useCallback(() => {
    setOpen(false);
  }, []);

  useEffect(() => {
    if (!disabled || !open) return;
    close();
  }, [close, disabled, open]);

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        disabled={disabled}
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => {
          setOpen(!open);
        }}
        onKeyDown={(event) => {
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            setOpen(true);
          }
        }}
        className={`inline-flex min-w-0 max-w-64 items-center gap-2 rounded-md px-2.5 py-1.5 text-right text-body transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${
          open
            ? 'bg-elevated text-primary'
            : 'text-secondary hover:bg-elevated/70 hover:text-primary'
        }`}
      >
        {selected?.icon && <selected.icon className="size-icon-md shrink-0" />}
        <span className={`truncate ${selected?.danger ? 'text-danger' : ''}`}>
          {selected?.label ?? placeholder}
        </span>
        <ChevronDown
          className={`size-icon-sm shrink-0 text-muted transition-transform ${open ? 'rotate-180' : ''}`}
        />
      </button>

      <Popover open={open} anchorRef={buttonRef} onClose={close} label={label} width={width}>
        <OptionPicker
          value={value}
          options={options}
          label={label}
          searchable={searchable}
          onChoose={(option) => {
            // Close before the parent update replaces editor rows; the popover
            // returns focus to the trigger as the panel unmounts.
            close();
            onChange(option.value);
          }}
        />
      </Popover>
    </>
  );
}

function OptionPicker<Value extends string>({
  value,
  options,
  label,
  searchable,
  onChoose,
}: {
  value: Value;
  options: readonly SelectOption<Value>[];
  label: string;
  searchable: boolean;
  onChoose: (option: SelectOption<Value>) => void;
}) {
  const [query, setQuery] = useState('');
  const [scrollTop, setScrollTop] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);
  const visible = useMemo(() => {
    const normalized = query.trim().toLowerCase();
    if (!normalized) return options;
    return options.filter((option) =>
      `${option.label}\n${option.detail ?? ''}\n${option.keywords ?? ''}`
        .toLowerCase()
        .includes(normalized),
    );
  }, [options, query]);
  const virtualized = visible.length > LARGE_LIST_THRESHOLD;
  // Lists this long carry one line per option.
  const rowHeight = useStoreSelector((state) => uiSizePx('control-md', state.theme.spacing));
  const picker = usePicker(
    visible.length,
    query ? 0 : visible.findIndex((option) => option.value === value),
  );

  // Opens centred on the chosen option. Runs once: the editor rebuilds an equal
  // option array every time its running timer ticks, which must not recentre.
  useLayoutEffect(() => {
    const list = listRef.current;
    if (!list || !virtualized) return;
    const centered = Math.max(
      0,
      picker.active * rowHeight - Math.floor((list.clientHeight - rowHeight) / 2),
    );
    // Set both the DOM scroll position and the virtual window before paint.
    list.scrollTop = centered;
    setScrollTop(centered);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- read only when opening
  }, []);

  // A virtual list keeps the highlighted option in view itself: it may not be
  // rendered yet when the arrows jump to the far end.
  useEffect(() => {
    const list = listRef.current;
    if (!list || !virtualized || picker.active < 0) return;
    const top = picker.active * rowHeight;
    const bottom = top + rowHeight;
    if (top < list.scrollTop) list.scrollTop = top;
    else if (bottom > list.scrollTop + list.clientHeight) {
      list.scrollTop = bottom - list.clientHeight;
    }
    setScrollTop(list.scrollTop);
  }, [picker.active, virtualized, rowHeight]);

  const optionWindow = virtualized
    ? virtualOptionWindow(visible.length, scrollTop, rowHeight)
    : { start: 0, end: visible.length, offset: 0, totalHeight: undefined };
  const rows = visible.slice(optionWindow.start, optionWindow.end).map((option, localIndex) => (
    <Fragment key={option.value}>
      {!virtualized && option.danger && <Menu.Divider />}
      <Picker.Option
        index={optionWindow.start + localIndex}
        icon={option.icon}
        checked={option.value === value}
        onSelect={() => {
          onChoose(option);
        }}
        // The height the virtual window counts in, whatever the text size.
        className={virtualized ? 'h-control-md' : undefined}
      >
        {virtualized ? (
          <Menu.Text description={option.detail !== option.label && option.detail}>
            {option.label}
          </Menu.Text>
        ) : (
          <span className="min-w-0 flex-1">
            <span className={`block truncate ${option.danger ? 'text-danger' : ''}`}>
              {option.label}
            </span>
            {option.detail && option.detail !== option.label && (
              <Menu.Description className="truncate">{option.detail}</Menu.Description>
            )}
          </span>
        )}
      </Picker.Option>
    </Fragment>
  ));

  return (
    // Enter chooses from the data: a virtual list may not have drawn the
    // highlighted option.
    <Picker
      state={picker}
      onEnter={(index) => {
        onChoose(visible[index]);
      }}
    >
      {searchable && (
        <Picker.Search
          value={query}
          aria-label={`Search ${label} options`}
          placeholder="Search"
          onChange={(event) => {
            setQuery(event.target.value);
            setScrollTop(0);
            if (listRef.current) listRef.current.scrollTop = 0;
          }}
        />
      )}
      <Picker.List
        ref={listRef}
        label={label}
        onScroll={(event) => {
          if (virtualized) setScrollTop(event.currentTarget.scrollTop);
        }}
        className="max-h-72 overscroll-contain"
      >
        {virtualized ? (
          <div className="relative" style={{ height: optionWindow.totalHeight }}>
            <div
              className="absolute inset-x-0 top-0"
              style={{ transform: `translateY(${String(optionWindow.offset)}px)` }}
            >
              {rows}
            </div>
          </div>
        ) : (
          rows
        )}
        {visible.length === 0 && <Menu.Note>No matches</Menu.Note>}
      </Picker.List>
    </Picker>
  );
}
