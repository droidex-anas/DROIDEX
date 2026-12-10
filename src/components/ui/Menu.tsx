import {
  createContext,
  useContext,
  useEffect,
  useRef,
  type ButtonHTMLAttributes,
  type HTMLAttributes,
  type KeyboardEvent,
  type Ref,
  type RefObject,
} from 'react';
import { useMergeRefs } from '@floating-ui/react';
import type { IconComponent } from '@droidex/icons';
import { cn } from './cn';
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
  /** The item whose select blink is running, if any. */
  blinkingRef: RefObject<HTMLButtonElement | null>;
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
  const blinkingRef = useRef<HTMLButtonElement>(null);
  const typeahead = useRef({ query: '', resetAt: 0 });

  // A blink cut short by closing the menu must not hold over into the next opening.
  useEffect(() => {
    if (!open) blinkingRef.current = null;
  }, [open]);

  // Opening highlights the checked choice, or else the first item, so the
  // arrows start from where the user already is. Items that arrive after
  // opening (read asynchronously) get the same start while nothing is
  // highlighted yet; the select blink also parks focus on the list.
  useEffect(() => {
    const list = listRef.current;
    if (!open || !list || document.activeElement !== list || blinkingRef.current) return;
    const items = enabledItems(list);
    const checked = items.find((item) => item.getAttribute('aria-checked') === 'true');
    (checked ?? items.at(0))?.focus({ preventScroll: true });
  }, [open, children]);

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

const ITEM_TONE = {
  neutral: 'text-primary focus:bg-elevated dark:focus:bg-active',
  danger: 'text-danger focus:bg-danger-soft',
};

interface MenuItemProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'onSelect'> {
  ref?: Ref<HTMLButtonElement>;
  icon?: IconComponent;
  danger?: boolean;
  onSelect: () => void;
}

function MenuItem({
  ref,
  icon: Icon,
  danger = false,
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
    blinkingRef.current = item;
    listRef.current?.focus({ preventScroll: true });
    await wait(SELECT_BLINK_MS);
    item.focus({ preventScroll: true });
    await wait(SELECT_BLINK_MS);
    // Closing the menu from elsewhere during the blink cleared the guard (and
    // may have handed it to the next opening's blink): the choice is dropped,
    // even while the closed menu is still fading out.
    if (blinkingRef.current !== item) return;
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
      role="menuitem"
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
        const item = itemRef.current;
        if (disabled || blinkingRef.current || item === document.activeElement) return;
        item?.focus({ preventScroll: true });
      }}
      className={cn(
        'flex w-full select-none items-center gap-2 rounded-md px-2 py-1.5 text-left text-body outline-none',
        'aria-disabled:cursor-not-allowed aria-disabled:opacity-40',
        ITEM_TONE[danger ? 'danger' : 'neutral'],
        className,
      )}
    >
      {Icon && (
        <Icon className={cn('size-icon-md shrink-0', !danger && 'text-muted')} aria-hidden="true" />
      )}
      {children}
    </button>
  );
}

// A trailing keyboard shortcut inside an item, in Mac glyphs (⌘ ⇧ ⌥ ⌃ ↩).
function MenuShortcut({ className, ...rest }: HTMLAttributes<HTMLSpanElement>) {
  return (
    <span
      {...rest}
      className={cn(
        'ml-auto shrink-0 rounded-sm bg-bg/70 px-1.5 text-caption tabular-nums text-secondary',
        className,
      )}
    />
  );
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
  Label: MenuLabel,
  Divider: MenuDivider,
});
