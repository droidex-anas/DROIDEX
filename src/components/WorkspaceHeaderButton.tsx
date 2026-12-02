import type { IconComponent } from '@droidex/icons';
import { Button } from './ui/Button';
import { Tooltip } from './ui/Tooltip';

export function WorkspaceHeaderButton({
  label,
  icon,
  onClick,
}: {
  label: string;
  icon: IconComponent;
  onClick: () => void;
}) {
  return (
    <Tooltip label={label} placement="bottom">
      <Button variant="ghost" size="sm" icon={icon} aria-label={label} onClick={onClick} />
    </Tooltip>
  );
}
