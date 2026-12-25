import { Bell, BellFilled } from '@droidex/icons';
import { Button } from './ui/Button';
import { Tooltip } from './ui/Tooltip';

export function UnreadFilterButton({
  unreadOnly,
  unreadCount,
  onToggle,
}: {
  unreadOnly: boolean;
  unreadCount: number;
  onToggle: () => void;
}) {
  const label = unreadOnly ? 'Show all sessions' : 'Show unread only';
  return (
    <Tooltip label={label} placement="bottom" className="relative shrink-0">
      <Button
        variant="ghost"
        size="md"
        icon={unreadOnly ? BellFilled : Bell}
        aria-label={unreadCount > 0 ? `${label}, ${String(unreadCount)} unread` : label}
        aria-pressed={unreadOnly}
        onClick={onToggle}
        className="touch-target"
      />
      {unreadCount > 0 && (
        <span className="pointer-events-none absolute right-2 top-2 size-1.5 rounded-full bg-presence-blue" />
      )}
    </Tooltip>
  );
}
