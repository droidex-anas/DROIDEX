import { Fragment, type ReactNode } from 'react';

/**
 * What a hover card says, in one order: where the thing lives, what it is
 * called, then a line about it or its state. A `Tooltip` with `variant="card"`
 * shows it.
 */
export function HoverCard({
  media,
  icon,
  context,
  title,
  description,
  badge,
  facts = [],
  notes = [],
  fill = false,
}: {
  /** A picture across the top, such as a page's preview image. */
  media?: ReactNode;
  /** A mark at icon-sm before the context line. */
  icon?: ReactNode;
  /** One muted line: the site, repository or harness the thing belongs to. */
  context?: ReactNode;
  /** The full name, two lines at most. A card without one is a bare context line. */
  title?: ReactNode;
  /** A sentence or two about it, instead of a status line. */
  description?: ReactNode;
  /** The status line's state, first on that line. */
  badge?: ReactNode;
  /** Short facts after the badge, set apart by " · ". */
  facts?: ReactNode[];
  /** Short labelled sentences under the rest, such as a task's "Done when". */
  notes?: { label: string; text: string }[];
  /** Takes the width it is given, for the same card laid in a panel rather than over it. */
  fill?: boolean;
}) {
  let width = title === undefined ? 'max-w-80' : 'w-80';
  if (fill) width = 'w-full';
  return (
    <div className={width}>
      {media}
      <div className="flex flex-col gap-1.5 p-3">
        {context !== undefined && (
          <div className="flex min-w-0 items-center gap-1.5 text-label text-muted">
            {icon}
            <span className="truncate">{context}</span>
          </div>
        )}
        {title !== undefined && (
          <p className="line-clamp-2 text-body-strong text-primary">{title}</p>
        )}
        {description !== undefined && (
          <p className="line-clamp-2 text-body text-secondary">{description}</p>
        )}
        {(badge !== undefined || facts.length > 0) && (
          // The facts move under the badge together rather than cut a name short.
          <div className="flex flex-wrap items-center gap-1.5">
            {badge}
            <span className="flex min-w-0 max-w-full items-center gap-1 text-caption tabular-nums text-muted">
              {facts.map((fact, index) => (
                <Fragment key={index}>
                  {index > 0 && <span aria-hidden="true">·</span>}
                  {typeof fact === 'string' ? <span className="shrink-0">{fact}</span> : fact}
                </Fragment>
              ))}
            </span>
          </div>
        )}
        {notes.map((note) => (
          <p key={note.label} className="line-clamp-2 text-caption text-secondary">
            <span className="text-muted">{note.label} </span>
            {note.text}
          </p>
        ))}
      </div>
    </div>
  );
}

/** A fact that may run long, such as a folder name: it truncates first, after its icon. */
export function HoverCardFact({ icon, children }: { icon?: ReactNode; children: ReactNode }) {
  return (
    <span className="flex min-w-0 items-center gap-1">
      {icon}
      <span className="truncate">{children}</span>
    </span>
  );
}
