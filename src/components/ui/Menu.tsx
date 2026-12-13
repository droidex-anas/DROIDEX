import {
  createContext,
  useContext,
  useEffect,
  useRef,
  type ButtonHTMLAttributes,
  type HTMLAttributes,
  type KeyboardEvent,
  type ReactNode,
  type Ref,
  type RefObject,
} from 'react';
import { useMergeRefs } from '@floating-ui/react';
import { Check, type IconComponent } from '@droidex/icons';
import { useViewportLayout } from '../../hooks/useViewportLayout';
import { cn } from './cn';
import { Kbd } from './Kbd';
import { isTypeaheadKey, navigationIndex, typeaheadIndex } from './menuKeys';
import { Popover, type PopoverProps } from './Popover';

// How long typed letters keep adding to one type-ahead query.
const TYPEAHEAD_RESET_MS = 500;
// The select blink: highlight off, then on, then close (feel.md).
const SELECT_BLINK_MS = 90;

// Items may pass role="menuitemcheckbox" or "menuitemradio" with aria-checked.
const ENABLED_ITEM = '[role^="menuitem"]:not([aria-disabled="true"])';

interface MenuContextValue {
  listRef: RefObject<HTMLDivElement | null>;
  /** The selection whose blink is running, if any: one token per selection,
   * since an item's element can outlive the opening it was chosen in. */
  blinkingRef: RefObject<object | null>;
  close: () => void;
}

const MenuContext = createContext<MenuContextValue | null>(null);

function useMenu(): MenuContextValue {
  const menu = useContext(MenuContext);
  if (!menu) throw new Error('Menu parts must be rendered inside <Menu>.');
  return menu;
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

type MenuProps = Omit<PopoverProps, 'role'>;

// A list of actions in a popover. Focus is the highlight: arrows, Home/End and
// type-ahead move it, the pointer moves it on hover, and choosing an item
// blinks it, closes the menu and then runs the item's action.
function MenuRoot({
  ref,
  open,
  width = 240,
  onClose,
  onKeyDown,
  className,
  children,
  ...rest
}: MenuProps) {
  const listRef = useRef<HTMLDivElement>(null);
  const mergedRef = useMergeRefs([listRef, ref]);
  const blinkingRef = useRef<object>(null);
  const typeahead = useRef({ query: '', resetAt: 0 });

  // A blink cut short by closing the menu must not hold over into the next
  // opening, and neither must the letters typed into the last one.
  useEffect(() => {
    if (open) return;
    blinkingRef.current = null;
    typeahead.current = { query: '', resetAt: 0 };
  }, [open]);

  // Opening highlights the checked choice, or else the first item, so the
  // arrows start from where the user already is. Items that arrive after
  // opening (read asynchronously) get the same start while nothing is
  // highlighted yet; the select blink also parks focus on the list. Touch has
  // no arrows to start, so nothing is highlighted before the finger lands.
  const { touch } = useViewportLayout();
  const focusOpeningItem = () => {
    const list = listRef.current;
    if (!open || touch || !list || document.activeElement !== list || blinkingRef.current) return;
    const items = enabledItems(list);
    const checked = items.find((item) => item.getAttribute('aria-checked') === 'true');
    (checked ?? items.at(0))?.focus({ preventScroll: true });
  };
  useEffect(focusOpeningItem, [open, touch, children]);

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    onKeyDown?.(event);
    if (event.defaultPrevented) return;
    // A menu is one Tab stop: Tab leaves it, like Escape.
    if (event.key === 'Tab') {
      event.preventDefault();
      onClose();
      return;
    }
    const items = enabledItems(listRef.current);
    const current = items.findIndex((item) => item === document.activeElement);
    let next = navigationIndex(event.key, current, items.length);
    if (next === null && isTypeaheadKey(event)) {
      const now = Date.now();
      const query =
        now < typeahead.current.resetAt ? typeahead.current.query + event.key : event.key;
      typeahead.current = { query, resetAt: now + TYPEAHEAD_RESET_MS };
      const labels = items.map((item) => item.textContent);
      const match = typeaheadIndex(labels, query, current);
      next = match < 0 ? null : match;
    }
    if (next === null) return;
    event.preventDefault();
    items[next].focus();
  };

  return (
    <MenuContext.Provider value={{ listRef, blinkingRef, close: onClose }}>
      <Popover
        {...rest}
        ref={mergedRef}
        open={open}
        role="menu"
        width={width}
        onClose={onClose}
        onKeyDown={handleKeyDown}
        // The opening focus lands on the list itself whenever the panel mounts
        // — in the commit the layer opens, or later in a lazy phone sheet —
        // and a render after it is not guaranteed, so the move onto the
        // opening item answers the focus itself rather than an effect's timing.
        onFocus={(event) => {
          if (event.target === listRef.current) focusOpeningItem();
        }}
        className={cn('overflow-y-auto p-1.5', className)}
      >
        {children}
      </Popover>
    </MenuContext.Provider>
  );
}

function enabledItems(list: HTMLElement | null): HTMLElement[] {
  return Array.from(list?.querySelectorAll<HTMLElement>(ENABLED_ITEM) ?? []);
}

// The row every item shares, in a menu, a picker or a row of actions beside
// them: one height, padding, radius, type and icon column.
export const ITEM_ROW =
  'flex w-full select-none items-center gap-2 rounded-md px-2 py-1.5 text-left text-body outline-none aria-disabled:cursor-not-allowed aria-disabled:opacity-40';

// The item highlight, by what moves it: keyboard focus in a menu, the active
// option of a picker, or the pointer and keyboard focus on an action row. A
// press shows it too, so a finger, which neither hovers nor focuses, sees it.
// Elevated on light, active on dark, where the raised layer already is the
// elevated rung.
export const ITEM_HIGHLIGHT = {
  focus: 'focus:bg-elevated active:bg-elevated dark:focus:bg-active dark:active:bg-active',
  active:
    'aria-selected:bg-elevated active:bg-elevated dark:aria-selected:bg-active dark:active:bg-active',
  pointer:
    'hover:bg-elevated active:bg-elevated focus-visible:bg-elevated aria-expanded:bg-elevated dark:hover:bg-active dark:active:bg-active dark:focus-visible:bg-active dark:aria-expanded:bg-active',
};

// The band of the window's tone that sets a footer, or a picker's search, apart.
export const BAND = 'bg-bg/40';

const ITEM_TONE = {
  neutral: `text-primary ${ITEM_HIGHLIGHT.focus}`,
  danger: 'text-danger focus:bg-danger-soft active:bg-danger-soft',
};

// An item's leading icon, its content and, for one choice of a set, the check
// at its end; the other choices keep the check's column.
export function ItemContent({
  icon: Icon,
  danger = false,
  checked,
  children,
}: {
  icon?: IconComponent;
  danger?: boolean;
  checked?: boolean;
  children?: ReactNode;
}) {
  return (
    <>
      {Icon && (
        <Icon className={cn('size-icon-md shrink-0', !danger && 'text-muted')} aria-hidden="true" />
      )}
      {children}
      {checked !== undefined && (
        <Check
          className={cn('ml-auto size-icon-sm shrink-0 text-accent', !checked && 'invisible')}
          aria-hidden="true"
        />
      )}
    </>
  );
}

interface MenuItemProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'onSelect'> {
  ref?: Ref<HTMLButtonElement>;
  icon?: IconComponent;
  danger?: boolean;
  /** Makes the item one choice of a set: a check at its end marks the chosen
   * one, and the other choices keep its column. */
  checked?: boolean;
  onSelect: () => void;
}

function MenuItem({
  ref,
  icon,
  danger = false,
  checked,
  disabled = false,
  onSelect,
  onClick,
  onPointerMove,
  className,
  children,
  ...rest
}: MenuItemProps) {
  const { listRef, blinkingRef, close } = useMenu();
  const itemRef = useRef<HTMLButtonElement>(null);
  const mergedRef = useMergeRefs([itemRef, ref]);

  const select = async () => {
    const item = itemRef.current;
    if (disabled || !item || blinkingRef.current) return;
    const blink = {};
    blinkingRef.current = blink;
    listRef.current?.focus({ preventScroll: true });
    await wait(SELECT_BLINK_MS);
    item.focus({ preventScroll: true });
    await wait(SELECT_BLINK_MS);
    // Closing the menu from elsewhere during the blink cleared the guard (and
    // may have handed it to the next opening's blink): the choice is dropped,
    // even while the closed menu is still fading out.
    if (blinkingRef.current !== blink) return;
    blinkingRef.current = null;
    // The item may have left the list during the blink.
    if (!item.isConnected) return;
    close();
    onSelect();
  };

  return (
    <button
      ref={mergedRef}
      type="button"
      role={checked === undefined ? 'menuitem' : 'menuitemradio'}
      aria-checked={checked}
      tabIndex={-1}
      aria-disabled={disabled || undefined}
      data-danger={danger || undefined}
      {...rest}
      onClick={(event) => {
        onClick?.(event);
        if (!event.defaultPrevented) void select();
      }}
      onPointerMove={(event) => {
        onPointerMove?.(event);
        // A finger scrolling the list is not pointing at what it crosses.
        if (event.pointerType === 'touch') return;
        const item = itemRef.current;
        if (disabled || blinkingRef.current || item === document.activeElement) return;
        item?.focus({ preventScroll: true });
      }}
      className={cn(ITEM_ROW, ITEM_TONE[danger ? 'danger' : 'neutral'], className)}
    >
      <ItemContent icon={icon} danger={danger} checked={checked}>
        {children}
      </ItemContent>
    </button>
  );
}

// A trailing keyboard shortcut inside an item.
function MenuShortcut({ className, ...rest }: HTMLAttributes<HTMLElement>) {
  // A shortcut is a key to press; a touch device has none to show it to.
  return <Kbd {...rest} className={cn('ml-auto hidden can-hover:inline', className)} />;
}

// Short trailing text inside an item: a count, a size, a time. Beside a
// check, the item's label takes the free space (`flex-1`).
function MenuMeta({ className, ...rest }: HTMLAttributes<HTMLSpanElement>) {
  return (
    <span
      {...rest}
      className={cn('ml-auto shrink-0 text-caption tabular-nums text-muted', className)}
    />
  );
}

// A line under an item's label saying what it does or where it leads.
function MenuDescription({ className, ...rest }: HTMLAttributes<HTMLSpanElement>) {
  return <span {...rest} className={cn('block text-caption text-muted', className)} />;
}

// An item's label with what it does beside it on the same line, aligned on
// their baseline. The description gives way first: it truncates, and the label
// only once the description has no room left. A phone sheet is too narrow to
// share the line, so there the description sits under the label.
function MenuText({
  description,
  className,
  children,
  ...rest
}: HTMLAttributes<HTMLSpanElement> & { description?: ReactNode }) {
  return (
    <span
      {...rest}
      className={cn(
        'flex min-w-0 flex-1 items-baseline gap-2 phone:flex-col phone:items-start phone:gap-0',
        className,
      )}
    >
      <span className="min-w-0 truncate phone:w-full">{children}</span>
      {description && (
        <span className="min-w-0 flex-1 truncate text-caption text-muted phone:w-full">
          {description}
        </span>
      )}
    </span>
  );
}

// A line of the list that is not an item: loading, empty or failed.
function MenuNote({ role, className, ...rest }: HTMLAttributes<HTMLParagraphElement>) {
  return (
    <p
      role={role}
      {...rest}
      className={cn(
        'px-2 py-1.5 text-caption',
        role === 'alert' ? 'text-danger' : 'text-muted',
        className,
      )}
    />
  );
}

// Items set apart at the foot of the menu on a band of the window's tone,
// reaching through the list's padding to its edges.
function MenuFooter({ className, ...rest }: HTMLAttributes<HTMLDivElement>) {
  return <div {...rest} className={cn('-mx-1.5 -mb-1.5 mt-1 p-1.5', BAND, className)} />;
}

function MenuLabel({ className, ...rest }: HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      role="presentation"
      {...rest}
      className={cn('select-none px-2 pb-1 pt-1.5 text-label text-muted', className)}
    />
  );
}

function MenuDivider({ className, ...rest }: HTMLAttributes<HTMLDivElement>) {
  return <div role="separator" {...rest} className={cn('h-2', className)} />;
}

export const Menu = Object.assign(MenuRoot, {
  Item: MenuItem,
  Shortcut: MenuShortcut,
  Meta: MenuMeta,
  Description: MenuDescription,
  Text: MenuText,
  Note: MenuNote,
  Footer: MenuFooter,
  Label: MenuLabel,
  Divider: MenuDivider,
});
