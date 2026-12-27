import {
  isValidElement,
  type ButtonHTMLAttributes,
  type ReactElement,
  type ReactNode,
  type Ref,
} from 'react';
import { type IconComponent } from '@droidex/icons';
import { Spinner } from './Spinner';
import { cn } from './cn';

type ButtonVariant = 'primary' | 'secondary' | 'raised' | 'ghost' | 'danger' | 'success' | 'update';
// `lg` is for the phone client's full-width actions; the desktop app has two sizes.
type ButtonSize = 'sm' | 'md' | 'lg';

// Hover states only apply while enabled, so a disabled button stays still.
// A ghost toggle that is on (pressed, its menu open, or `data-selected`)
// brightens its icon instead of taking a fill, and a selected ghost tab takes
// the `elevated` fill; a pressed secondary toggle (one chip of a choice group)
// takes the `active` fill. A raised button is the secondary one on raised
// chrome, such as a board sheet, whose surface on dark is the `elevated` rung.
const VARIANT: Record<ButtonVariant, string> = {
  primary: 'bg-text text-bg enabled:hover:opacity-90',
  secondary:
    'bg-elevated text-secondary enabled:hover:bg-active enabled:hover:text-primary aria-pressed:bg-active aria-pressed:text-primary',
  raised:
    'bg-raised-hover text-secondary enabled:hover:bg-raised-pressed enabled:hover:text-primary',
  ghost:
    'text-muted enabled:hover:bg-raised-hover enabled:hover:text-secondary enabled:active:bg-raised-hover enabled:active:text-secondary enabled:aria-pressed:text-primary enabled:aria-expanded:text-primary enabled:data-[selected]:text-primary enabled:aria-selected:bg-elevated enabled:aria-selected:text-primary',
  danger: 'bg-danger-soft text-danger enabled:hover:bg-danger enabled:hover:text-bg',
  success: 'bg-success-soft text-success enabled:hover:bg-success enabled:hover:text-bg',
  update: 'bg-update text-on-update enabled:hover:bg-update-hover',
};

const SIZE: Record<ButtonSize, { text: string; square: string }> = {
  sm: { text: 'h-control-sm min-w-16 px-2.5 text-label', square: 'size-control-sm' },
  md: { text: 'h-control-md min-w-16 px-3 text-body-strong', square: 'size-control-md' },
  lg: { text: 'h-control-lg min-w-16 px-3 text-body-strong', square: 'size-control-lg' },
};

interface ButtonBaseProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  ref?: Ref<HTMLButtonElement>;
  variant?: ButtonVariant;
  size?: ButtonSize;
  shape?: 'default' | 'round';
  /** Swaps the icon (or the label) for a spinner and keeps the button's width. */
  loading?: boolean;
  /** The icon: a component, or a ready-made glyph such as a custom mark. */
  icon?: IconComponent | ReactElement;
  /** Classes for the label span, such as a width cap or responsive hiding. */
  labelClassName?: string;
  /** Lets the button shrink in a crowded row, truncating its label. */
  shrinkable?: boolean;
  /** Uses opacity-only feedback for circular actions that predate the standard press motion. */
  motion?: 'press' | 'opacity';
  /** Work is already in flight: block repeat activation without the unavailable disabled treatment. */
  busy?: boolean;
}

// Icon-only buttons have no visible label, so they must name themselves.
export type ButtonProps = ButtonBaseProps &
  (
    | { children: ReactNode; icon?: IconComponent | ReactElement }
    | { children?: undefined; icon: IconComponent | ReactElement; 'aria-label': string }
  );

export function Button({
  ref,
  variant = 'secondary',
  size = 'md',
  shape = 'default',
  loading = false,
  icon: Icon,
  labelClassName,
  shrinkable = false,
  motion = 'press',
  busy = false,
  type = 'button',
  disabled,
  className,
  children,
  ...rest
}: ButtonProps) {
  const iconOnly = children === undefined;
  const spinner = <Spinner className="size-icon-md shrink-0 animate-spin" aria-hidden="true" />;
  // Without an icon to swap, the label stays in place (invisible) to hold the width.
  const labelHidden = loading && !Icon;
  return (
    <button
      ref={ref}
      type={type}
      aria-busy={loading || busy || undefined}
      data-loading={loading || undefined}
      {...rest}
      disabled={disabled === true || busy}
      className={cn(
        'relative inline-flex select-none items-center justify-center gap-2',
        motion === 'press'
          ? 'transition duration-150 ease-out enabled:active:scale-97 enabled:active:duration-75'
          : 'transition-opacity',
        disabled === true && 'disabled:cursor-not-allowed disabled:opacity-40',
        busy && 'opacity-90',
        !shrinkable && 'shrink-0',
        shape === 'round' ? 'rounded-full' : 'rounded-md',
        iconOnly ? SIZE[size].square : SIZE[size].text,
        VARIANT[variant],
        className,
      )}
    >
      {Icon &&
        (loading ? (
          spinner
        ) : isValidElement(Icon) ? (
          Icon
        ) : (
          <Icon className="size-icon-md shrink-0" aria-hidden="true" />
        ))}
      {children !== undefined && (
        <span className={cn('truncate', labelHidden && 'invisible', labelClassName)}>
          {children}
        </span>
      )}
      {labelHidden && <span className="absolute inset-0 grid place-items-center">{spinner}</span>}
    </button>
  );
}
