import { useEffect, useState } from 'react';
import { cn } from '../../components/ui/cn';

const SHOW_AFTER_MS = 300;
const TITLE_WIDTHS = ['w-1/3', 'w-1/4', 'w-2/5', 'w-1/3', 'w-1/5', 'w-1/4'];

/** Rows in the shape of the files on their way. A quick answer never shows them. */
export function ArtifactRowsSkeleton({
  label,
  rowClassName,
}: {
  label: string;
  /** The height and side padding of the rows they stand in for. */
  rowClassName: string;
}) {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    const timer = window.setTimeout(() => {
      setShown(true);
    }, SHOW_AFTER_MS);
    return () => {
      window.clearTimeout(timer);
    };
  }, []);
  return (
    <div role="status" aria-label={label} aria-busy="true">
      {shown &&
        TITLE_WIDTHS.map((width, index) => (
          <div
            key={index}
            className={cn('flex animate-pulse items-center gap-3 opacity-60', rowClassName)}
          >
            <span className="size-8 shrink-0 rounded-sm bg-elevated" />
            <span className={cn('h-2.5 rounded-sm bg-elevated', width)} />
            <span className="ml-auto h-2.5 w-32 rounded-sm bg-elevated" />
          </div>
        ))}
    </div>
  );
}
