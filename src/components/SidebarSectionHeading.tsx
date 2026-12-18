import type { ReactNode } from 'react';
import { ChevronRight } from '@droidex/icons';
import { Spinner } from './ui/Spinner';
import { CountBadge } from './ui/Badge';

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
  // Shown only while folded, standing in for the hidden rows: how many there
  // are, and whether one of them is working or unread.
  count?: number;
  working?: boolean;
  unread?: boolean;
  action?: ReactNode;
}) {
  const folded = !open;
  return (
    <div className="flex items-center gap-1.5 pb-1 pl-3 pr-2.5 pt-1">
      <h3 className="min-w-0 flex-1">
        <button
          type="button"
          onClick={onToggle}
          aria-expanded={open}
          className={`group/heading flex w-full cursor-pointer items-center gap-1 rounded-sm text-left text-label transition-colors ${
            folded && unread ? 'font-semibold text-primary' : 'text-muted hover:text-secondary'
          }`}
        >
          <span className="truncate">{label}</span>
          <ChevronRight
            className={`size-icon-sm shrink-0 opacity-50 transition group-hover/heading:opacity-100 ${open ? 'rotate-90' : ''}`}
          />
          {folded && unread && <span className="sr-only">, unread</span>}
          {folded && (working || count !== undefined) && (
            <span className="ml-auto flex shrink-0 items-center gap-1.5">
              {working && (
                <Spinner
                  className="size-icon-sm text-muted motion-safe:animate-spin-slow"
                  aria-label="working"
                />
              )}
              {count !== undefined && <CountBadge size="sm">{count}</CountBadge>}
            </span>
          )}
        </button>
      </h3>
      {/* A section with no action keeps the slot, so every count sits in one column. */}
      {action ?? <span aria-hidden="true" className="box-content size-icon-sm shrink-0 p-0.5" />}
    </div>
  );
}
