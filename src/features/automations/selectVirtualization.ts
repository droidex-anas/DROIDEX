export const LARGE_LIST_THRESHOLD = 72;
// A menu row's height in CSS pixels (the body line and its padding), for the
// virtual window. Lists this long carry one line per option.
export const VIRTUAL_ROW_HEIGHT = 30;
const VIRTUAL_LIST_HEIGHT = 288;
const VIRTUAL_OVERSCAN = 6;

export function virtualOptionWindow(
  count: number,
  scrollTop: number,
  viewportHeight = VIRTUAL_LIST_HEIGHT,
): { start: number; end: number; offset: number; totalHeight: number } {
  const visible = Math.ceil(viewportHeight / VIRTUAL_ROW_HEIGHT);
  const start = Math.max(0, Math.floor(scrollTop / VIRTUAL_ROW_HEIGHT) - VIRTUAL_OVERSCAN);
  const end = Math.min(count, start + visible + VIRTUAL_OVERSCAN * 2);
  return {
    start,
    end,
    offset: start * VIRTUAL_ROW_HEIGHT,
    totalHeight: count * VIRTUAL_ROW_HEIGHT,
  };
}
