import type { ReactNode } from 'react';
import { SectionHeader } from '../../components/ui/SectionHeader';

/* A named part of a panel view, under the heading the Tasks home uses. Put
   sections in a `px-2` column, so headings, rows and text share the panel's
   20px edge. */
export function PanelSection({
  title,
  count,
  action,
  children,
}: {
  title: string;
  /** Drawn beside the title, as Done's count is on the home. */
  count?: number;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section aria-label={title} className="flex flex-col">
      <SectionHeader
        inset
        title={
          count === undefined ? (
            title
          ) : (
            <>
              {title} <span className="tabular-nums">{count}</span>
            </>
          )
        }
        action={action}
      />
      {children}
    </section>
  );
}

/** Prose in a section, on the rows' text edge, its line breaks kept. */
export function PanelText({
  children,
  muted = false,
  clamped = false,
}: {
  children: ReactNode;
  muted?: boolean;
  /** Three lines at most, as a preview of something opened in full elsewhere. */
  clamped?: boolean;
}) {
  return (
    <p
      className={`whitespace-pre-wrap break-words px-3 py-1 text-body ${muted ? 'text-muted' : 'text-primary'}`}
    >
      {/* Clamped inside the padding, so a fourth line does not show through it. */}
      {clamped ? <span className="line-clamp-3">{children}</span> : children}
    </p>
  );
}
