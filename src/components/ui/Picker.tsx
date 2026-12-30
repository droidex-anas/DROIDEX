// A search field above a list of options, in a popover. The search keeps focus
// while the arrows move the highlight, Enter chooses the highlighted option and
// the pointer highlights what it rests on. Without a search the list takes the
// keys itself. Options are Menu's rows, so a picker and a menu line up.

import {
  createContext,
  useContext,
  useEffect,
  useId,
  useState,
  type ButtonHTMLAttributes,
  type ChangeEvent,
  type HTMLAttributes,
  type InputHTMLAttributes,
  type KeyboardEvent,
  type ReactNode,
  type Ref,
} from 'react';
import { Search, type IconComponent } from '@droidex/icons';
import { Spinner } from './Spinner';
import { useViewportLayout } from '../../hooks/useViewportLayout';
import { cn } from './cn';
import { Input } from './Field';
import { BAND, ITEM_HIGHLIGHT, ITEM_ROW, ItemContent } from './Menu';
import { navigationIndex } from './menuKeys';

export interface PickerState {
  /** The option the keys are on, -1 while there is none. */
  active: number;
  count: number;
  move: (index: number) => void;
  /** Back to the start option, as typing a search does. */
  restart: () => void;
}

/**
 * Which option is highlighted among `count`: the one the user moved to, or
 * else `start` (the checked option, or the first match of a search; -1 for
 * none). A list whose options can arrive or reorder while it is open passes
 * their `keys`, so the highlight stays on the option and not on its place.
 */
export function usePicker(count: number, start: number, keys?: readonly string[]): PickerState {
  const [moved, setMoved] = useState<number | string | null>(null);
  const place = typeof moved === 'string' ? (keys?.indexOf(moved) ?? -1) : moved;
  const active = Math.min(place === null || place < 0 ? start : place, count - 1);
  return {
    active,
    count,
    move: (index) => {
      setMoved(keys?.[index] ?? index);
    },
    restart: () => {
      setMoved(null);
    },
  };
}

interface PickerContextValue extends PickerState {
  listId: string;
  onKeyDown: (event: KeyboardEvent<HTMLElement>) => void;
}

const PickerContext = createContext<PickerContextValue | null>(null);

function usePickerContext(): PickerContextValue {
  const picker = useContext(PickerContext);
  if (!picker) throw new Error('Picker parts must be rendered inside <Picker>.');
  return picker;
}

function optionId(listId: string, index: number): string {
  return `${listId}-${String(index)}`;
}

function isDisabled(id: string): boolean {
  return document.getElementById(id)?.getAttribute('aria-disabled') === 'true';
}

function PickerRoot({
  state,
  onEnter,
  children,
}: {
  state: PickerState;
  /** Chooses the option at an index from the data. A list that does not render
   * every option passes it; otherwise Enter clicks the highlighted option. */
  onEnter?: (index: number) => void;
  children: ReactNode;
}) {
  const listId = useId();
  const { active, count, move } = state;

  useEffect(() => {
    if (active >= 0) {
      document.getElementById(optionId(listId, active))?.scrollIntoView({ block: 'nearest' });
    }
  }, [listId, active]);

  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.defaultPrevented || event.nativeEvent.isComposing) return;
    if (event.key === 'Enter') {
      if (active < 0) return;
      event.preventDefault();
      if (onEnter) onEnter(active);
      else document.getElementById(optionId(listId, active))?.click();
      return;
    }
    // Home and End move the caret while the search has focus.
    const inSearch = event.target instanceof HTMLInputElement;
    if (inSearch && (event.key === 'Home' || event.key === 'End')) return;
    let next = navigationIndex(event.key, active, count);
    if (next === null) return;
    event.preventDefault();
    // Step past options that cannot be chosen, in the direction of travel.
    const step = event.key === 'ArrowUp' || event.key === 'End' ? 'ArrowUp' : 'ArrowDown';
    for (let tries = 1; tries < count && isDisabled(optionId(listId, next)); tries += 1) {
      next = navigationIndex(step, next, count) ?? next;
    }
    if (!isDisabled(optionId(listId, next))) move(next);
  };

  return (
    <PickerContext.Provider value={{ ...state, listId, onKeyDown }}>
      {children}
    </PickerContext.Provider>
  );
}

interface PickerSearchProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'children'> {
  ref?: Ref<HTMLInputElement>;
  /** Shows a spinner at the end while the list is being refreshed. */
  busy?: boolean;
  /** Borderless search row with no leading icon or band. */
  bare?: boolean;
  /** A control in the search icon's place, such as the way back from a second list. */
  leading?: ReactNode;
  /** Controls at the end of the strip, such as a preview toggle. */
  children?: ReactNode;
}

// The search strip at the head of the picker, on the footer's band.
function PickerSearch({
  busy = false,
  bare = false,
  leading,
  onChange,
  onKeyDown,
  children,
  ...rest
}: PickerSearchProps) {
  const picker = usePickerContext();
  // On touch a layer never opens into a field (openingFocus.ts): the keyboard
  // would rise over the list the finger came to scroll. Not focusing it at all
  // spares the layer taking focus back.
  const { touch } = useViewportLayout();
  return (
    <div
      className={cn(
        'flex shrink-0 items-center',
        bare ? 'px-3.5 py-2.5' : cn('gap-2 px-3.5 py-2', BAND),
      )}
    >
      {!bare &&
        (leading ?? (
          <span className="flex w-icon-md shrink-0 justify-center">
            <Search aria-hidden className="size-icon-sm text-muted" />
          </span>
        ))}
      <Input
        variant="embedded"
        autoFocus={!touch}
        role="combobox"
        aria-expanded
        aria-controls={picker.listId}
        aria-activedescendant={
          picker.active < 0 ? undefined : optionId(picker.listId, picker.active)
        }
        spellCheck={false}
        {...rest}
        onChange={(event: ChangeEvent<HTMLInputElement>) => {
          picker.restart();
          onChange?.(event);
        }}
        onKeyDown={(event) => {
          onKeyDown?.(event);
          picker.onKeyDown(event);
        }}
      />
      {busy && (
        <Spinner
          aria-hidden
          className="size-icon-sm shrink-0 motion-safe:animate-spin-slow text-accent"
        />
      )}
      {children}
    </div>
  );
}

interface PickerListProps extends Omit<HTMLAttributes<HTMLDivElement>, 'onKeyDown'> {
  ref?: Ref<HTMLDivElement>;
  /** Accessible name of the list. */
  label: string;
}

// The scrolling list of options. Its className may cap its height.
function PickerList({ label, className, children, ...rest }: PickerListProps) {
  const picker = usePickerContext();
  return (
    <div
      id={picker.listId}
      role="listbox"
      aria-label={label}
      aria-activedescendant={picker.active < 0 ? undefined : optionId(picker.listId, picker.active)}
      tabIndex={0}
      {...rest}
      onKeyDown={picker.onKeyDown}
      className={cn('min-h-0 flex-1 overflow-y-auto py-1.5 pl-1.5 outline-none', className)}
    >
      {children}
    </div>
  );
}

// The option owns its pointer handlers; a caller passes `onSelect`.
interface PickerOptionProps extends Omit<
  HTMLAttributes<HTMLDivElement>,
  'onSelect' | 'onClick' | 'onMouseDown' | 'onMouseMove'
> {
  /** Its place among the options the keys move through. */
  index: number;
  icon?: IconComponent;
  /** Makes the option one choice of a set, as `Menu.Item checked` does. */
  checked?: boolean;
  disabled?: boolean;
  /** One glyph in a grid, such as an emoji, instead of a row. */
  cell?: boolean;
  onSelect: () => void;
}

const CELL =
  'flex h-control-md select-none items-center justify-center rounded-md text-heading outline-none';

function PickerOption({
  index,
  icon,
  checked,
  disabled = false,
  cell = false,
  onSelect,
  className,
  children,
  ...rest
}: PickerOptionProps) {
  const picker = usePickerContext();
  const active = index === picker.active;
  return (
    <div
      id={optionId(picker.listId, index)}
      role="option"
      aria-selected={active}
      data-highlighted={active || undefined}
      aria-checked={checked}
      aria-disabled={disabled || undefined}
      {...rest}
      // Keeps focus in the search, or on the list, which own the keys.
      onMouseDown={(event) => {
        event.preventDefault();
      }}
      onMouseMove={() => {
        if (!active && !disabled) picker.move(index);
      }}
      onClick={() => {
        if (!disabled) onSelect();
      }}
      className={cn(
        cell ? CELL : ITEM_ROW,
        'cursor-pointer text-primary',
        ITEM_HIGHLIGHT.active,
        className,
      )}
    >
      <ItemContent icon={icon} checked={checked}>
        {children}
      </ItemContent>
    </div>
  );
}

interface PickerActionProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  ref?: Ref<HTMLButtonElement>;
  icon?: IconComponent;
  /** Makes the row a choice that is held, with a check once it is made. */
  checked?: boolean;
}

// A row that runs an action rather than choosing an option, such as Create
// branch in the footer: an item's look, highlighted by the pointer and focus.
function PickerAction({ icon, checked, className, children, ...rest }: PickerActionProps) {
  return (
    <button
      type="button"
      aria-pressed={checked}
      {...rest}
      className={cn(ITEM_ROW, 'text-primary', ITEM_HIGHLIGHT.pointer, className)}
    >
      <ItemContent icon={icon} checked={checked}>
        {children}
      </ItemContent>
    </button>
  );
}

// Actions set apart at the foot of the picker, on the band of the window's tone.
function PickerFooter({ className, ...rest }: HTMLAttributes<HTMLDivElement>) {
  return <div {...rest} className={cn('shrink-0 p-1.5', BAND, className)} />;
}

export const Picker = Object.assign(PickerRoot, {
  Search: PickerSearch,
  List: PickerList,
  Option: PickerOption,
  Action: PickerAction,
  Footer: PickerFooter,
});
