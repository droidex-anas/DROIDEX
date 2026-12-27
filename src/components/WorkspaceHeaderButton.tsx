import type { Ref } from 'react';
import type { IconComponent } from '@droidex/icons';
import { Button } from './ui/Button';
import { Tooltip } from './ui/Tooltip';

/** An icon control in a pane's top bar. `pressed` marks a tool that is in use. */
export function WorkspaceHeaderButton({
  ref,
  label,
  icon,
  pressed,
  disabled,
  loading,
  onClick,
}: {
  ref?: Ref<HTMLButtonElement>;
  label: string;
  icon: IconComponent;
  pressed?: boolean;
  disabled?: boolean;
  loading?: boolean;
  onClick: () => void;
}) {
  return (
    <Tooltip label={label} placement="bottom">
      <Button
        ref={ref}
        variant={pressed ? 'secondary' : 'ghost'}
        size="sm"
        icon={icon}
        aria-label={label}
        aria-pressed={pressed}
        disabled={disabled}
        loading={loading}
        onClick={onClick}
      />
    </Tooltip>
  );
}
