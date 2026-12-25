import type { ReactNode } from 'react';
import { ChevronRight } from '@droidex/icons';
import { Spinner } from './ui/Spinner';
import { CountBadge } from './ui/Badge';

// The one gap between two sections of the sidebar, in every view: between the
// sections of a list, and below a block that stands on its own. Inside a section
// every step is one row, from the heading on.
export const SECTION_GAP = 'space-y-4 short:space-y-2';
export const SECTION_GAP_BELOW = 'pb-4 short:pb-2';

/** A section's title in a sidebar, as tall as the rows under it. */
export function SidebarHeading({ children }: { children: ReactNode }) {
  return (
    <div className="flex min-h-control-md select-none items-center gap-2 px-3 text-label text-muted">
      {children}
    </div>
  );
}

// A collapsible sidebar section label: text with a trailing chevron, no fill.
// The label brightens on hover; an optional trailing action (e.g. "+") sits
// outside the toggle so it never collapses the section.
export function SidebarSectionHeading({
  label,
  open,
  onToggle,
  count,
  working = false,
  unread = false,
  action,
}: {
  label: string;
  open: boolean;
  onToggle: () => void;
  // A section of running chats leads with a spinner.
  working?: boolean;
  // Shown only while folded, standing in for the hidden rows: how many there
  // are, and whether one of them is unread.
  count?: number;
  unread?: boolean;
  action?: ReactNode;
}) {
  const folded = !open;
  return (
    <SidebarHeading>
      <h3 className="min-w-0 flex-1">
        <button
          type="button"
          onClick={onToggle}
          aria-expanded={open}
          className={`group/heading flex w-full cursor-pointer items-center gap-1 rounded-md text-left transition-colors ${
            folded && unread ? 'font-semibold text-primary' : 'hover:text-secondary'
          }`}
        >
          {working && (
            <Spinner
              className="size-icon-sm shrink-0 motion-safe:animate-spin-slow"
              aria-hidden="true"
            />
          )}
          <span className="truncate">{label}</span>
          <ChevronRight
            className={`size-icon-sm shrink-0 opacity-50 transition group-hover/heading:opacity-100 ${open ? 'rotate-90' : ''}`}
          />
          {folded && unread && <span className="sr-only">, unread</span>}
          {folded && count !== undefined && (
            <CountBadge size="sm" className="shrink-0">
              {count}
            </CountBadge>
          )}
        </button>
      </h3>
      {action}
    </SidebarHeading>
  );
}
