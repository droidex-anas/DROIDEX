import { useSidebarPagination } from '../hooks/useSidebarPagination';
import { useState, type ReactNode } from 'react';
import { LayoutGroup } from 'framer-motion';
import type { SessionSummary } from '@droidex/protocol';
import { CircleCheck } from '@droidex/icons';
import { ACTIVITY_SECTIONS, type ActivitySection } from '../lib/sidebarActivity';
import { SECTION_GAP, SidebarSectionHeading } from './SidebarSectionHeading';
import { EmptyState } from './ui/EmptyState';
import { SidebarMovingRow, SidebarSessionList, sidebarOrder } from './SidebarSessionList';

interface Props {
  sessions: SessionSummary[];
  activeAppSessionId: string | null;
  sectionFor: (session: SessionSummary) => ActivitySection;
  renderRow: (session: SessionSummary) => ReactNode;
  limit: number;
}

// An inbox the user clears: chats grouped by what they need from the user,
// most urgent first. Recent and settled chats live in Workspaces, and Working
// waits folded to one line. Rows and chat actions are shared with workspace
// browsing.
export function SidebarActivity({
  sessions,
  activeAppSessionId,
  sectionFor,
  renderRow,
  limit,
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
      <div className={SECTION_GAP}>
        {groups.every(({ rows }) => rows.length === 0) && (
          <EmptyState
            icon={CircleCheck}
            title="You're all caught up"
            description="Finished chats are in Workspaces."
            className="py-8"
          />
        )}
        {groups.map(({ group, rows }) => {
          if (rows.length === 0) return null;
          const working = group.key === 'working';
          // A folded group would hide the chat on screen.
          const open =
            openGroups[group.key] ??
            (!working || rows.some((session) => session.appSessionId === activeAppSessionId));
          return (
            <section key={group.key} aria-label={group.label}>
              <SidebarSectionHeading
                label={working ? `${String(rows.length)} working` : group.label}
                open={open}
                count={working ? undefined : rows.length}
                working={working}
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
      </div>
    </LayoutGroup>
  );
}
