import { useStoreSelector, type AppState } from '../../hooks/useStore';
import { chatDisplayTitle, isDesignChat } from '../../lib/chatMetadata';
import { sessionIsLive } from '../../lib/sessions';
import type { ProviderKind, SessionSummary } from '@droidex/protocol';
import { livePage, tabPage, type FocusedPage, type TabPage } from './tabStrip';
import { focusedTile, gridTiles } from './tileGrid';

export interface TabItem {
  id: string;
  kind: FocusedPage['kind'];
  label: string;
  // Chat tabs only: the harness mark, and whether a turn is running.
  provider: ProviderKind | null;
  live: boolean;
  design: boolean;
  // The canvas a design tab is named after, once it is known.
  canvasId: string | null;
  // The Project a Project tab is named after.
  projectId: string | null;
  // A split tab names every tile in its tooltip and shows its tile count.
  title: string;
  tileCount: number;
}

const VIEW_LABELS = {
  'pull-requests': 'Pull requests',
  automations: 'Automations',
  library: 'Library',
  profile: 'Profile',
} as const;

function pageItem(state: AppState, id: string, page: FocusedPage): TabItem {
  const item = {
    id,
    provider: null,
    live: false,
    design: false,
    canvasId: null,
    projectId: null,
    tileCount: 1,
  };
  if (page.kind === 'new-chat') {
    const canvas = page.draft?.canvas;
    const label = canvas ? 'New design' : 'New chat';
    return {
      ...item,
      kind: 'new-chat',
      label,
      title: label,
      design: canvas !== undefined,
      canvasId: canvas?.canvasId ?? null,
    };
  }
  if (page.kind === 'project') {
    return {
      ...item,
      kind: 'project',
      label: 'Project',
      title: 'Project',
      projectId: page.projectId,
    };
  }
  if (page.kind !== 'chat') {
    const label = VIEW_LABELS[page.kind];
    return { ...item, kind: page.kind, label, title: label };
  }
  // A restored tab can name a chat the first session list has not reported yet.
  const sessions: Partial<Record<string, SessionSummary>> = state.sessions;
  const session = sessions[page.appSessionId];
  if (!session) return { ...item, kind: 'chat', label: 'Chat', title: 'Chat' };
  const meta = state.chatMetadata[page.appSessionId];
  const label = chatDisplayTitle(session, meta);
  const design = isDesignChat(meta);
  return {
    ...item,
    kind: 'chat',
    label,
    title: label,
    provider: session.provider,
    live: sessionIsLive(session),
    design,
    canvasId: design ? (state.canvasAttachments[page.appSessionId] ?? null) : null,
  };
}

// A split tab reads as its focused tile, and is live while any tile is.
function tabItem(state: AppState, id: string, page: TabPage): TabItem {
  if (page.kind !== 'tiles') return pageItem(state, id, page);
  const items = gridTiles(page.grid).map((tile) => pageItem(state, id, tile.page));
  return {
    ...pageItem(state, id, focusedTile(page.grid).page),
    live: items.some((item) => item.live),
    title: items.map((item) => item.label).join(', '),
    tileCount: items.length,
  };
}

/** Every tab as the strip names it; the phone's overflow menu lists the same. */
export function useTabItems(): TabItem[] {
  return useStoreSelector(selectTabItems, equalTabItems);
}

function selectTabItems(state: AppState): TabItem[] {
  const live = livePage(state);
  return state.tabStrip.tabs.map((tab) =>
    tabItem(state, tab.id, tabPage(state.tabStrip, tab, live)),
  );
}

function equalTabItems(previous: TabItem[], next: TabItem[]): boolean {
  return (
    previous.length === next.length &&
    previous.every((item, index) => {
      const other = next[index];
      return (
        item.id === other.id &&
        item.kind === other.kind &&
        item.label === other.label &&
        item.provider === other.provider &&
        item.live === other.live &&
        item.design === other.design &&
        item.canvasId === other.canvasId &&
        item.projectId === other.projectId &&
        item.title === other.title &&
        item.tileCount === other.tileCount
      );
    })
  );
}
