import { X } from '@droidex/icons';
import { Button } from '../ui/Button';

/** A problem with the page, said over it so the page keeps its place and size. */
export function PageNotice({
  message,
  onRetry,
  onDismiss,
}: {
  message: string;
  onRetry?: () => void;
  onDismiss: () => void;
}) {
  return (
    <div
      role="alert"
      className="pointer-events-auto flex items-center gap-1 rounded-lg bg-raised py-2 pl-4 pr-2 text-body text-secondary shadow-lg"
    >
      <span className="mr-2 line-clamp-3 min-w-0 flex-1 [overflow-wrap:anywhere]">{message}</span>
      {onRetry && (
        <Button size="sm" onClick={onRetry}>
          Retry
        </Button>
      )}
      <Button variant="ghost" size="sm" icon={X} aria-label="Dismiss" onClick={onDismiss} />
    </div>
  );
}
