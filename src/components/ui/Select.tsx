// One value picked from a short list: a filled field that shows the value and
// opens a menu of the choices, the current one checked. Picking blinks and
// closes as every menu does.
import { useRef, useState, type ButtonHTMLAttributes, type ReactNode, type Ref } from 'react';
import { ChevronDown } from '@droidex/icons';
import { cn } from './cn';
import { Menu } from './Menu';

export interface SelectOption<T extends string> {
  value: T;
  label: string;
  /** A swatch or logo before the label, in the field as well as the menu. */
  icon?: ReactNode;
  /** Why it cannot be chosen. It stays in the menu, dimmed. */
  disabledReason?: string | undefined;
}

// engineering.md: a menu is 200–320px wide, and a select's matches its field within that.
const MENU_WIDTH = { min: 200, max: 320 };

export function Select<T extends string>({
  label,
  value,
  options,
  onChange,
  placeholder = 'Select…',
  disabled = false,
  className,
}: {
  /** Names the field and its menu. */
  label: string;
  value: T;
  options: readonly SelectOption<T>[];
  onChange: (value: T) => void;
  placeholder?: string;
  /** Shows the value but takes no click or key. */
  disabled?: boolean;
  /** Sets the field's width, where a row of settings does not. */
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const [width, setWidth] = useState(MENU_WIDTH.min);
  const fieldRef = useRef<HTMLButtonElement>(null);
  const chosen = options.find((option) => option.value === value);
  const text = chosen?.label ?? placeholder;

  const show = () => {
    const fieldWidth = fieldRef.current?.offsetWidth ?? 0;
    setWidth(Math.min(MENU_WIDTH.max, Math.max(MENU_WIDTH.min, fieldWidth)));
    setOpen(true);
  };

  return (
    <>
      <SelectField
        ref={fieldRef}
        label={label}
        text={text}
        icon={chosen?.icon}
        open={open}
        haspopup="menu"
        disabled={disabled}
        onClick={() => {
          if (open) setOpen(false);
          else show();
        }}
        onKeyDown={(event) => {
          if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
          event.preventDefault();
          show();
        }}
        className={className}
      />
      <Menu
        open={open}
        onClose={() => {
          setOpen(false);
        }}
        anchorRef={fieldRef}
        label={label}
        width={width}
      >
        {options.map((option) => {
          const checked = option.value === value;
          return (
            <Menu.Item
              key={option.value}
              checked={checked}
              disabled={option.disabledReason !== undefined}
              title={option.disabledReason}
              onSelect={() => {
                if (!checked) onChange(option.value);
              }}
              className="tabular-nums"
            >
              {option.icon}
              <span className="min-w-0 flex-1 truncate">{option.label}</span>
            </Menu.Item>
          );
        })}
      </Menu>
    </>
  );
}

/** The filled field a select shows its value in, for a choice that opens something else than a menu. */
export function SelectField({
  ref,
  label,
  text,
  icon,
  open,
  haspopup,
  className = 'w-52',
  ...button
}: Pick<
  ButtonHTMLAttributes<HTMLButtonElement>,
  'className' | 'disabled' | 'onClick' | 'onKeyDown'
> & {
  ref: Ref<HTMLButtonElement>;
  /** Names the field. */
  label: string;
  /** The value. */
  text: string;
  icon?: ReactNode;
  open: boolean;
  haspopup: 'menu' | 'dialog';
}) {
  return (
    <button
      ref={ref}
      type="button"
      aria-haspopup={haspopup}
      aria-expanded={open}
      aria-label={`${label}: ${text}`}
      {...button}
      className={cn(
        'flex h-control-md min-w-0 shrink-0 select-none items-center justify-between gap-2 rounded-md px-3 text-body tabular-nums text-primary transition-colors duration-quick ease-smooth-out',
        open ? 'bg-active' : 'bg-elevated enabled:hover:bg-active',
        'disabled:cursor-not-allowed disabled:opacity-40',
        className,
      )}
    >
      <span className="flex min-w-0 items-center gap-2">
        {icon}
        <span className="truncate">{text}</span>
      </span>
      <ChevronDown
        aria-hidden="true"
        className={cn(
          'size-icon-sm shrink-0 text-muted transition-transform duration-quick',
          open && 'rotate-180',
        )}
      />
    </button>
  );
}
