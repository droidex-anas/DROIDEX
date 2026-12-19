import { useSidebarPagination } from '../hooks/useSidebarPagination';
import { useState, type ReactNode } from 'react';
import { LayoutGroup } from 'framer-motion';
import type { SessionSummary } from '@droidex/protocol';
import { ACTIVITY_SECTIONS, type ActivitySection } from '../lib/sidebarActivity';
import { SidebarSectionHeading } from './SidebarSectionHeading';
import { SidebarMovingRow, SidebarSessionList, sidebarOrder } from './SidebarSessionList';

interface Props {
  sessions: SessionSummary[];
  activeAppSessionId: string | null;
  sectionFor: (session: SessionSummary) => ActivitySection;
  renderRow: (session: SessionSummary) => ReactNode;
  limit: number;
  // Chats aged out of the inbox; they stay reachable from Workspaces.
  hiddenCount: number;
}

// Settled is out of the way until asked for. A few working chats are worth
// watching; past that the section folds to a count.
function startsOpen(section: ActivitySection, rows: number): boolean {
  if (section === 'settled') return false;
  return section !== 'working' || rows <= 3;
}

// An inbox: chats grouped by what they need from the user, most urgent first.
// Rows and chat actions are shared with workspace browsing.
export function SidebarActivity({
  sessions,
  activeAppSessionId,
  sectionFor,
  renderRow,
  limit,
  hiddenCount,
}: Props) {
  const [openGroups, setOpenGroups] = useState<Partial<Record<string, boolean>>>({});
  const { defaultVisibleCount, visibleCountFor, showMore, showLess } = useSidebarPagination(limit);
  const [shownAt] = useState(Date.now);
  const groups = ACTIVITY_SECTIONS.map((group) => ({
    group,
    rows: sessions.filter((session) => sectionFor(session) === group.key),
  }));
  const order = sidebarOrder(groups.map(({ rows }) => rows));
  // A chat that changes state moves to another group. The groups are separate
  // lists, so the row would unmount in one and mount in the other and read as
  // a blink; a shared layout id lets it glide to its new place instead.
  const renderMovingRow = (session: SessionSummary) => (
    <SidebarMovingRow
      key={session.appSessionId}
      layoutId={`inbox-${session.appSessionId}`}
      order={order}
      arriving={session.createdAt > shownAt}
    >
      {renderRow(session)}
    </SidebarMovingRow>
  );
  return (
    <LayoutGroup id="sidebar-inbox">
      <div className="space-y-3">
        {sessions.length === 0 && (
          <p className="px-3 py-2 text-caption text-muted">
            {hiddenCount > 0 ? 'Nothing to show right now.' : 'No tasks match this view.'}
          </p>
        )}
        {groups.map(({ group, rows }) => {
          if (rows.length === 0) return null;
          // A folded group would hide the chat on screen.
          const open =
            openGroups[group.key] ??
            (startsOpen(group.key, rows.length) ||
              rows.some((session) => session.appSessionId === activeAppSessionId));
          return (
            <section key={group.key} aria-label={group.label}>
              <SidebarSectionHeading
                label={group.label}
                open={open}
                count={rows.length}
                working={group.key === 'working'}
                onToggle={() => {
                  setOpenGroups({ ...openGroups, [group.key]: !open });
                }}
              />
              {open && (
                <SidebarSessionList
                  sessions={rows}
                  activeAppSessionId={activeAppSessionId}
                  visibleCount={visibleCountFor(group.key)}
                  defaultVisibleCount={defaultVisibleCount}
                  renderRow={renderMovingRow}
                  onShowMore={() => {
                    showMore(group.key);
                  }}
                  onShowLess={() => {
                    showLess(group.key);
                  }}
                />
              )}
            </section>
          );
        })}
        {hiddenCount > 0 && (
          <p className="px-3 pt-1 text-caption tabular-nums text-muted/70">
            {String(hiddenCount)} older {hiddenCount === 1 ? 'chat lives' : 'chats live'} in
            Workspaces.
          </p>
        )}
      </div>
    </LayoutGroup>
  );
}
