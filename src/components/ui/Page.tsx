import { useRef, type HTMLAttributes, type ReactNode, type RefObject } from 'react';
import { useViewportLayout } from '../../hooks/useViewportLayout';
import { cn } from './cn';
import { WindowBar } from './WindowBar';
import { useScrolling } from './useScrolling';

type PageMeasure = 'reading' | 'wide';

const MEASURE: Record<PageMeasure, string> = {
  reading: 'max-w-page-reading',
  wide: 'max-w-page-wide',
};

interface PageProps extends HTMLAttributes<HTMLDivElement> {
  /** `reading` (672px) for screens read top to bottom, `wide` (960px) for lists to scan. */
  measure: PageMeasure;
  scrollRef?: RefObject<HTMLDivElement | null>;
  /** The page's own controls, in the window strip; on a phone, a row above the content. */
  bar?: ReactNode;
  children: ReactNode;
}

// The frame of a standalone screen (rules.md "Frame"). The window's drag strip
// is its top row, outside the scroller, so the title never slides under the
// window controls that move into that strip when the sidebar collapses. Below
// it the column scrolls, centred at its measure inside a `space-8` gutter,
// with the title box 48px below the top of the main area.
export function Page({
  measure,
  className,
  children,
  bar,
  scrollRef: externalScrollRef,
  ...rest
}: PageProps) {
  const internalScrollRef = useRef<HTMLDivElement>(null);
  const scrollRef = externalScrollRef ?? internalScrollRef;
  useScrolling(scrollRef);
  const { phone } = useViewportLayout();
  return (
    <div {...rest} className={cn('flex h-full min-h-0 min-w-0 flex-1 flex-col', className)}>
      {/* A phone has no window to drag. */}
      {!phone && <WindowBar>{bar}</WindowBar>}
      {phone && bar && <div className="flex shrink-0 items-center gap-2 px-2">{bar}</div>}
      <div
        ref={scrollRef}
        className="min-h-0 flex-1 overflow-y-auto px-8 pb-10 pt-3 can-hover:scrollbar-gutter-both phone:overscroll-contain phone:px-4"
      >
        <div className={cn('mx-auto w-full', MEASURE[measure])}>{children}</div>
      </div>
    </div>
  );
}

interface PageHeaderProps extends Omit<HTMLAttributes<HTMLDivElement>, 'title'> {
  /** The page's name; a short tag such as a status badge can follow it. */
  title: ReactNode;
  /** One line under the title. */
  description?: ReactNode;
  /** Controls on the right edge, level with the title. */
  actions?: ReactNode;
}

// The title block every page opens with. It carries the `space-6` gap to the
// page body below it (rules.md "Spacing between things"). In a narrow window the
// actions drop under a description they would otherwise squeeze into a column. On
// a phone the top bar already names the page, so the title hides.
export function PageHeader({ title, description, actions, className, ...rest }: PageHeaderProps) {
  const { phone } = useViewportLayout();
  return (
    <div
      {...rest}
      className={cn(
        'flex flex-wrap items-start gap-x-6 gap-y-4 pb-6 phone:flex-col phone:gap-3',
        !description && !actions && 'phone:hidden',
        className,
      )}
    >
      <div
        className={cn('min-w-0 flex-1', description ? 'basis-64 phone:basis-auto' : 'phone:hidden')}
      >
        <h1 className="flex items-baseline gap-2.5 text-balance text-heading text-primary phone:hidden">
          {title}
        </h1>
        {description ? (
          <div className="mt-1 text-pretty text-body text-muted phone:mt-0">{description}</div>
        ) : null}
      </div>
      {actions ? (
        // As tall as the title's one line, so taller buttons centre on it.
        <div
          style={phone ? undefined : { height: '1lh' }}
          className="flex shrink-0 items-center gap-2 text-heading phone:w-full phone:flex-wrap"
        >
          {actions}
        </div>
      ) : null}
    </div>
  );
}
