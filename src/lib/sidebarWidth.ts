export const SIDEBAR_DEFAULT_WIDTH_PX = 280;
// Narrower, the centred wordmark would run into the sidebar toggle.
export const SIDEBAR_MIN_WIDTH_PX = 280;
export const SIDEBAR_MAX_WIDTH_PX = 480;
// Dragged this narrow, the sidebar folds away instead of resizing.
export const SIDEBAR_COLLAPSE_BELOW_PX = 200;

export function clampSidebarWidth(widthPx: number): number {
  return Math.min(SIDEBAR_MAX_WIDTH_PX, Math.max(SIDEBAR_MIN_WIDTH_PX, Math.round(widthPx)));
}
