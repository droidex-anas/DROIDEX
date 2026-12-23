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
    <div className="flex items-center gap-2 px-3 py-2">
      <h3 className="min-w-0 flex-1">
        <button
          type="button"
          onClick={onToggle}
          aria-expanded={open}
          className={`group/heading flex w-full cursor-pointer items-center gap-1 rounded-md text-left text-body transition-colors ${
            folded && unread ? 'font-semibold text-primary' : 'text-muted hover:text-secondary'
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
            <CountBadge size="sm" className="ml-auto shrink-0">
              {count}
            </CountBadge>
          )}
        </button>
      </h3>
      {/* A section with no action keeps the slot, so every count sits in one column. */}
      {action ?? <span aria-hidden="true" className="size-icon-md shrink-0" />}
    </div>
  );
}
