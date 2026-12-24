import {
  HISTORY_INDEXING_INCOMPLETE_MESSAGE,
  HISTORY_SEARCH_UNAVAILABLE_MESSAGE,
} from '../lib/historyStatusCopy';
import type { SidebarSearchNoticeKind } from '../lib/sidebarSearchStatus';
import { Button } from './ui/Button';

export interface SidebarSearchNoticeAction {
  label: string;
  onClick: () => void;
}

export default function SidebarSearchNotice({
  kind,
  layout,
  emptyMessage,
  action,
}: {
  kind: SidebarSearchNoticeKind;
  layout: 'empty' | 'inline';
  emptyMessage?: string;
  action?: SidebarSearchNoticeAction;
}) {
  const message = noticeMessage(kind, emptyMessage);
  const testId = noticeTestId(kind);

  const button = action && (
    <Button variant="raised" size="sm" onClick={action.onClick} data-testid="sidebar-search-widen">
      {action.label}
    </Button>
  );

  if (layout === 'inline') {
    return (
      <div
        role="status"
        data-testid={testId}
        className="flex min-h-control-md items-center justify-between gap-3 px-2.5 text-body text-pretty text-muted"
      >
        <span>{message}</span>
        {button}
      </div>
    );
  }

  return (
    <div
      role="status"
      data-testid={testId}
      className="flex flex-col items-center gap-3 px-4 py-8 text-center text-body text-pretty text-muted"
    >
      <div>{message}</div>
      {button}
    </div>
  );
}

function noticeMessage(kind: SidebarSearchNoticeKind, emptyMessage?: string): string {
  switch (kind) {
    case 'unavailable':
      return HISTORY_SEARCH_UNAVAILABLE_MESSAGE;
    case 'indexing':
      return HISTORY_INDEXING_INCOMPLETE_MESSAGE;
    case 'pending':
      return 'Searching messages...';
    case 'empty':
      return emptyMessage ?? 'No sessions found';
  }
}

function noticeTestId(kind: SidebarSearchNoticeKind): string | undefined {
  switch (kind) {
    case 'unavailable':
      return 'sidebar-search-unavailable';
    case 'indexing':
      return 'sidebar-search-indexing';
    case 'pending':
    case 'empty':
      return undefined;
  }
}
