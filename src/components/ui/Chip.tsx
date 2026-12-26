import { isValidElement, type ButtonHTMLAttributes, type ReactElement, type Ref } from 'react';
import type { IconComponent } from '@droidex/icons';
import { cn } from './cn';

interface ChipProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  ref?: Ref<HTMLButtonElement>;
  /** The leading icon: a component, drawn at icon-sm, or a ready-made mark such as a model logo. */
  icon?: IconComponent | ReactElement;
}

// A compact picker in the composer's quiet row: the model, reasoning and
// autonomy controls. It takes the hover fill, and the pressed fill while the
// menu it opens is up. `disabled` mutes it while it cannot act; `aria-disabled`
// dims it further but keeps it focusable, so its title can say why.
export function Chip({
  ref,
  icon: Icon,
  type = 'button',
  className,
  children,
  ...rest
}: ChipProps) {
  const ariaDisabled = rest['aria-disabled'] === true || rest['aria-disabled'] === 'true';
  let tone =
    'text-secondary hover:bg-raised-hover hover:text-primary active:bg-raised-hover active:text-primary aria-expanded:bg-active aria-expanded:text-primary aria-pressed:bg-active aria-pressed:text-primary';
  if (rest.disabled) tone = 'cursor-not-allowed text-muted';
  else if (ariaDisabled) tone = 'cursor-default text-muted opacity-60';

  return (
    <button
      ref={ref}
      type={type}
      {...rest}
      className={cn(
        'flex h-control-sm min-w-0 select-none items-center gap-2 rounded-md text-label transition-colors',
        // With nothing beside its icon, it is square, like an icon button.
        children ? 'px-2.5' : 'w-control-sm justify-center',
        tone,
        className,
      )}
    >
      {Icon &&
        (isValidElement(Icon) ? (
          Icon
        ) : (
          <Icon className="size-icon-sm shrink-0" aria-hidden="true" />
        ))}
      {children}
    </button>
  );
}
