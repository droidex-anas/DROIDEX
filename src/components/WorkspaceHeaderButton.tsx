import type { IconComponent } from '@droidex/icons';
import { Button } from './ui/Button';
import { Tooltip } from './ui/Tooltip';

/** An icon control in a pane's top bar. `pressed` marks a tool that is in use. */
export function WorkspaceHeaderButton({
  label,
  icon,
  pressed,
  disabled,
  loading,
  onClick,
}: {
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
