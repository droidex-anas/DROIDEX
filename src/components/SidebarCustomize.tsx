import { lazy, useCallback, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ListFilter } from '@droidex/icons';
import { Button } from './ui/Button';
import { Popover } from './ui/Popover';
import { Tooltip } from './ui/Tooltip';
import { LazyBoundary } from './ui/LazyBoundary';
import {
  DEFAULT_SIDEBAR_PREFERENCES,
  type SidebarActivityPreferences,
} from '../lib/sidebarActivity';

const LazyMenu = lazy(() => import('./SidebarCustomizeMenu'));

interface Props {
  preferences: SidebarActivityPreferences;
  unreadOnly: boolean;
  unreadCount: number;
  onChange: (preferences: SidebarActivityPreferences) => void;
  onMarkAllRead: () => void;
  /** The button sits beside the list's own heading, in `headingSlot`; otherwise it keeps a row. */
  inHeading: boolean;
  headingSlot: HTMLElement | null;
}

// Trigger-bar copy of the menu's view labels; kept exhaustive by the type so a
// new view fails to compile here. The menu itself owns the canonical table.
// The Workspaces list names itself in its own heading, so it needs none.
const VIEW_LABELS: Record<SidebarActivityPreferences['view'], string | null> = {
  workspaces: null,
  activity: 'Activity',
  'pull-requests': 'Pull request',
};

// The always-visible trigger chrome stays synchronous: only the closed-by-default
// popover body is lazy, so first paint never pops in or shifts, and a failed
// chunk is contained inside the popover by the boundary.
export function SidebarCustomize({
  preferences,
  unreadOnly,
  unreadCount,
  onChange,
  onMarkAllRead,
  inHeading,
  headingSlot,
}: Props) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  // One button for the whole life of the sidebar, moved between the two places,
  // so its open menu stays attached when a choice in it rebuilds the list.
  const [host] = useState(() => {
    const element = document.createElement('span');
    element.className = 'contents';
    return element;
  });
  const [rowSlot, setRowSlot] = useState<HTMLElement | null>(null);
  const place = inHeading ? headingSlot : rowSlot;
  useLayoutEffect(() => {
    place?.append(host);
  }, [place, host]);
  // Stable so the popover keeps its place in the Escape stack across
  // rerenders; a new identity would re-push it above an open flyout.
  const close = useCallback(() => {
    setOpen(false);
  }, []);
  // Activity ignores the ordering and status filter the other views keep.
  const customized =
    preferences.limit !== DEFAULT_SIDEBAR_PREFERENCES.limit ||
    (preferences.view !== 'activity' &&
      (preferences.filter !== DEFAULT_SIDEBAR_PREFERENCES.filter ||
        preferences.order !== DEFAULT_SIDEBAR_PREFERENCES.order));

  const button = (
    <Tooltip label="View options">
      <Button
        ref={trigger}
        variant="ghost"
        size="sm"
        icon={ListFilter}
        onClick={() => {
          if (open) close();
          else setOpen(true);
        }}
        aria-label="View options"
        aria-haspopup="menu"
        aria-expanded={open}
        data-selected={customized || undefined}
      />
    </Tooltip>
  );
  return (
    <>
      {createPortal(button, host)}
      {!inHeading && (
        <div className="ml-5 mr-3.5 flex min-h-control-md items-center gap-2">
          <span className="flex-1 text-label text-muted">
            {unreadOnly ? 'Unread' : VIEW_LABELS[preferences.view]}
          </span>
          {unreadOnly && unreadCount > 0 && (
            <button
              type="button"
              onClick={onMarkAllRead}
              className="rounded-md text-label text-muted transition-colors hover:text-primary"
            >
              Mark all as read
            </button>
          )}
          <span ref={setRowSlot} className="contents" />
        </div>
      )}
      <Popover
        open={open}
        onClose={close}
        anchorRef={trigger}
        placement="bottom-start"
        label="View options"
        width={256}
        className="overflow-visible"
      >
        <LazyBoundary
          error={
            <div className="p-3 text-label text-muted">
              View options unavailable. Reload the window to try again.
            </div>
          }
          loading={<div className="h-48" />}
        >
          <LazyMenu
            preferences={preferences}
            unreadCount={unreadCount}
            onChange={onChange}
            onMarkAllRead={onMarkAllRead}
            close={close}
          />
        </LazyBoundary>
      </Popover>
    </>
  );
}
