export const LARGE_LIST_THRESHOLD = 72;
const VIRTUAL_LIST_HEIGHT = 288;
const VIRTUAL_OVERSCAN = 6;

export function virtualOptionWindow(
  count: number,
  scrollTop: number,
  rowHeight: number,
  viewportHeight = VIRTUAL_LIST_HEIGHT,
): { start: number; end: number; offset: number; totalHeight: number } {
  const visible = Math.ceil(viewportHeight / rowHeight);
  const start = Math.max(0, Math.floor(scrollTop / rowHeight) - VIRTUAL_OVERSCAN);
  const end = Math.min(count, start + visible + VIRTUAL_OVERSCAN * 2);
  return {
    start,
    end,
    offset: start * rowHeight,
    totalHeight: count * rowHeight,
  };
}
