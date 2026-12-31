import type { ReactNode } from 'react';

/** What resting on a tag shows: what it names and how that stands. */
export function TagCard({
  mark,
  title,
  detail,
}: {
  mark: ReactNode;
  title: string;
  detail: string;
}) {
  return (
    <span className="flex w-80 items-center gap-3 p-3">
      <span className="flex size-control-md shrink-0 items-center justify-center rounded-lg bg-bg text-primary">
        {mark}
      </span>
      <span className="min-w-0 flex-1">
        <span className="line-clamp-2 text-body-strong text-primary">{title}</span>
        <span className="block truncate text-body text-muted">{detail}</span>
      </span>
    </span>
  );
}
