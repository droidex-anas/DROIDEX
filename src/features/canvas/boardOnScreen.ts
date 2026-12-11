// The board a canvas pane shows and what is selected on it. The canvas menu
// reads it from outside the pane's tree: expanded, the menu sits in the
// window's header (`CanvasHeader`), which App renders apart from the pane, and
// App sizes the chat column by the columns docked beside the board. The other
// way, the chat column beside the board offers the board a slot, where the
// board lays its column tabs (`CanvasColumnTabs`), and the tabs tell the column
// what they show and take its keys.

import { useSyncExternalStore, type KeyboardEvent } from 'react';
import type { CanvasFrame } from '@droidex/protocol';
import type { ColumnTab } from './boardKeys';

export interface BoardOnScreen {
  appSessionId: string;
  canvasId: string;
  /** The pane's chat is attached to this canvas, so it can add frames to it. */
  attached: boolean;
  /** Every frame on the board, in the canvas's order. */
  frames: readonly CanvasFrame[];
  /** The selected frames, in the order the user picked them. */
  selected: CanvasFrame[];
  focusFrame: (designId: string) => void;
  /** Columns docked beside the board, each `w-sidebar` wide: Edit's element panel. */
  sideColumns: number;
}

/** The tabs a board lays in a chat's column. */
export interface ColumnTabsOnScreen {
  /** The chat, or a board panel lying over the transcript. */
  shown: ColumnTab;
  /** ⌥0, ⌥1 and ⌥2 pressed anywhere in the column. */
  onKeyDown: (event: KeyboardEvent<HTMLElement>) => void;
}

const boards = new Map<string, BoardOnScreen>();
/** The chat columns beside a board, by chat. */
const columnSlots = new Map<string, HTMLElement>();
/** The tabs in those columns, by chat. */
const columnTabs = new Map<string, ColumnTabsOnScreen>();
const listeners = new Set<() => void>();

function notify(): void {
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Keeps `value` under `key` until the returned cleanup runs; a later value under the same key replaces it. */
function hold<Value>(map: Map<string, Value>, key: string, value: Value): () => void {
  map.set(key, value);
  notify();
  return () => {
    if (map.get(key) !== value) return;
    map.delete(key);
    notify();
  };
}

/** Shows `board` until the returned cleanup runs; a later pane on the same canvas replaces it. */
export function showBoard(board: BoardOnScreen): () => void {
  return hold(boards, board.canvasId, board);
}

/** The columns docked beside the board a chat's canvas pane shows; 0 without one. */
export function useSideColumns(appSessionId: string | null): number {
  return useSyncExternalStore(subscribe, () => {
    for (const board of boards.values()) {
      if (board.appSessionId === appSessionId) return board.sideColumns;
    }
    return 0;
  });
}

export function useBoardOnScreen(canvasId: string | null): BoardOnScreen | null {
  return useSyncExternalStore(subscribe, () =>
    canvasId === null ? null : (boards.get(canvasId) ?? null),
  );
}

/** Offers the board of a chat's canvas pane `slot`, in that chat's column, until the returned cleanup runs. */
export function offerColumnSlot(appSessionId: string, slot: HTMLElement): () => void {
  return hold(columnSlots, appSessionId, slot);
}

/** Where the board of a chat's canvas pane lays its column tabs; null while the chat column has no board beside it. */
export function useColumnSlot(appSessionId: string): HTMLElement | null {
  return useSyncExternalStore(subscribe, () => columnSlots.get(appSessionId) ?? null);
}

/** Lays `tabs` in a chat's column until the returned cleanup runs. */
export function showColumnTabs(appSessionId: string, tabs: ColumnTabsOnScreen): () => void {
  return hold(columnTabs, appSessionId, tabs);
}

/** The tabs a board lays in a chat's column; null while it lays none there. */
export function useColumnTabs(appSessionId: string | null): ColumnTabsOnScreen | null {
  return useSyncExternalStore(subscribe, () =>
    appSessionId === null ? null : (columnTabs.get(appSessionId) ?? null),
  );
}
