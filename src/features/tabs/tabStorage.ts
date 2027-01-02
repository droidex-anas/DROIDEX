// Open tabs persist across launches; closed tabs stay with the window that
// closed them. Stored tabs are untrusted: a page that does not parse is dropped,
// and so is a chat or view an earlier tab already shows.

import type { AppState } from '../../hooks/useStore';
import {
  focusedPage,
  initialTabStrip,
  livePage,
  tabPage,
  tabWithoutChats,
  type LivePageSource,
  type Tab,
  type TabPage,
  type TabStrip,
} from './tabStrip';
import {
  MAX_COLUMNS,
  MAX_TILES_PER_COLUMN,
  clampSplit,
  gridTiles,
  type Tile,
  type TileColumn,
  type TileGrid,
  type TilePage,
} from './tileGrid';
import { getLocalStorage } from '../../lib/localStorage';

type NewChatDraft = NonNullable<AppState['draftChat']>;

const TAB_STRIP_STORAGE_KEY = 'droid-tab-strip';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function sanitizeDraft(value: unknown): NewChatDraft | null {
  if (!isRecord(value)) return null;
  if (typeof value.cwd !== 'string') return null;
  if (
    value.executionMode !== 'worktree' &&
    value.executionMode !== 'persistent-worktree' &&
    value.executionMode !== 'local'
  ) {
    return null;
  }
  return {
    cwd: value.cwd,
    executionMode: value.executionMode,
    ...(typeof value.branch === 'string' ? { branch: value.branch } : {}),
    ...(isRecord(value.canvas) && isCanvasId(value.canvas.canvasId)
      ? { canvas: { canvasId: value.canvas.canvasId } }
      : {}),
  };
}

function isCanvasId(value: unknown): value is string | null {
  return value === null || (typeof value === 'string' && value.length > 0);
}

function sanitizeTilePage(value: Record<string, unknown>): TilePage | null {
  if (value.kind === 'new-chat') return { kind: 'new-chat', draft: sanitizeDraft(value.draft) };
  if (value.kind !== 'chat') return null;
  return typeof value.appSessionId === 'string' && value.appSessionId.length > 0
    ? { kind: 'chat', appSessionId: value.appSessionId }
    : null;
}

function sanitizeTile(value: unknown): Tile | null {
  if (!isRecord(value) || typeof value.id !== 'string' || !isRecord(value.page)) return null;
  const page = sanitizeTilePage(value.page);
  return page && { id: value.id, page };
}

function sanitizeColumn(value: unknown): TileColumn | null {
  if (!isRecord(value) || !Array.isArray(value.tiles) || typeof value.rowSplit !== 'number') {
    return null;
  }
  const stored: unknown[] = value.tiles;
  if (stored.length === 0 || stored.length > MAX_TILES_PER_COLUMN) return null;
  const tiles = stored.map(sanitizeTile).filter((tile) => tile !== null);
  if (tiles.length !== stored.length) return null;
  return { tiles, rowSplit: clampSplit(value.rowSplit) };
}

function gridChatIds(grid: TileGrid): string[] {
  return gridTiles(grid).flatMap((tile) =>
    tile.page.kind === 'chat' ? [tile.page.appSessionId] : [],
  );
}

// A grid that breaks its own rules is dropped whole rather than repaired:
// distinct tile ids, each chat once, at most one new chat, and two tiles or more.
function sanitizeGrid(value: unknown): TileGrid | null {
  if (!isRecord(value) || !Array.isArray(value.columns)) return null;
  if (typeof value.columnSplit !== 'number' || typeof value.focusedTileId !== 'string') {
    return null;
  }
  const stored: unknown[] = value.columns;
  if (stored.length === 0 || stored.length > MAX_COLUMNS) return null;
  const columns = stored.map(sanitizeColumn).filter((column) => column !== null);
  if (columns.length !== stored.length) return null;
  const grid: TileGrid = {
    columns,
    columnSplit: clampSplit(value.columnSplit),
    focusedTileId: value.focusedTileId,
  };
  const tiles = gridTiles(grid);
  const chats = gridChatIds(grid);
  const isValid =
    tiles.length >= 2 &&
    new Set(tiles.map((tile) => tile.id)).size === tiles.length &&
    new Set(chats).size === chats.length &&
    tiles.length - chats.length <= 1 &&
    tiles.some((tile) => tile.id === grid.focusedTileId);
  return isValid ? grid : null;
}

function pageChatIds(page: TabPage): string[] {
  if (page.kind === 'chat') return [page.appSessionId];
  return page.kind === 'tiles' ? gridChatIds(page.grid) : [];
}

// A view is open in at most one tab; each Project is a view of its own.
function viewKey(page: TabPage): string | null {
  switch (page.kind) {
    case 'pull-requests':
    case 'automations':
    case 'library':
    case 'teammates':
    case 'profile':
      return page.kind;
    case 'project':
      return `project:${page.projectId}`;
    default:
      return null;
  }
}

function sanitizePage(value: unknown): TabPage | null {
  if (!isRecord(value)) return null;
  switch (value.kind) {
    case 'tiles': {
      const grid = sanitizeGrid(value.grid);
      return grid && { kind: 'tiles', grid };
    }
    case 'pull-requests':
    case 'automations':
    case 'library':
    case 'teammates':
    case 'profile':
      return { kind: value.kind };
    case 'project':
      return typeof value.projectId === 'string' && value.projectId
        ? { kind: 'project', projectId: value.projectId }
        : null;
    default:
      return sanitizeTilePage(value);
  }
}

export function loadTabStrip(): TabStrip {
  try {
    const raw = getLocalStorage()?.getItem(TAB_STRIP_STORAGE_KEY);
    if (!raw) return initialTabStrip();
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed) || !Array.isArray(parsed.tabs)) return initialTabStrip();
    const stored: unknown[] = parsed.tabs;
    const tabs: Tab[] = [];
    const tabIds = new Set<string>();
    const openChatIds = new Set<string>();
    const openViews = new Set<string>();
    for (const entry of stored) {
      if (!isRecord(entry) || typeof entry.id !== 'string' || tabIds.has(entry.id)) continue;
      const sanitized = sanitizePage(entry.page);
      if (!sanitized) continue;
      const tab = tabWithoutChats(
        {
          id: entry.id,
          page: sanitized,
          tileId:
            typeof entry.tileId === 'string' && entry.tileId.length > 0
              ? entry.tileId
              : crypto.randomUUID(),
        },
        (chatId) => openChatIds.has(chatId),
        false,
      );
      const view = tab && viewKey(tab.page);
      if (!tab || (view && openViews.has(view))) continue;
      tabs.push(tab);
      tabIds.add(entry.id);
      for (const chatId of pageChatIds(tab.page)) openChatIds.add(chatId);
      if (view) openViews.add(view);
    }
    if (tabs.length === 0) return initialTabStrip();
    const active = tabs.find((tab) => tab.id === parsed.activeTabId) ?? tabs[0];
    return { tabs, activeTabId: active.id, closedTabs: [] };
  } catch {
    return initialTabStrip();
  }
}

/** The draft the active tab was saved on, which a launch restores as the live one. */
export function activeTabDraft(strip: TabStrip): NewChatDraft | null {
  const page = strip.tabs.find((tab) => tab.id === strip.activeTabId)?.page;
  if (!page) return null;
  const focused = focusedPage(page);
  return focused.kind === 'new-chat' ? focused.draft : null;
}

// The active tab saves the live page, so a launch finds it as it was left.
export function saveTabStrip(state: LivePageSource): void {
  const strip = state.tabStrip;
  const live = livePage(state);
  try {
    getLocalStorage()?.setItem(
      TAB_STRIP_STORAGE_KEY,
      JSON.stringify({
        tabs: strip.tabs.map((tab) => ({
          id: tab.id,
          tileId: tab.tileId,
          page: tabPage(strip, tab, live),
        })),
        activeTabId: strip.activeTabId,
      }),
    );
  } catch {
    // Tabs are a convenience; a full disk only costs them on the next launch.
  }
}
