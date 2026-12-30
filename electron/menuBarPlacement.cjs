// Where the bot's panel stands under its menu bar icon, in screen points.
const PANEL_WIDTH = 380;
const PANEL_HEIGHTS = { compact: 340, expanded: 720 };
const MENU_BAR_GAP = 6;
const SCREEN_MARGIN = 8;

function clamp(value, min, max) {
  return Math.max(min, Math.min(value, max));
}

/**
 * What the panel stands by: its icon and the screen that holds it. macOS leaves
 * an icon out of a full menu bar and reports it at the foot of the screen, so
 * the panel then stands in the top right corner, where notifications do.
 */
function panelPlace(tray, { bounds, workArea }) {
  if (tray.y < bounds.y + tray.height) return { tray, workArea };
  return { tray: { ...tray, x: bounds.x + bounds.width - tray.width, y: bounds.y }, workArea };
}

// A menu bar that hides itself is not taken out of the work area, so the icon
// says where it ends.
function panelTop({ tray, workArea }) {
  return Math.max(workArea.y, tray.y + tray.height) + MENU_BAR_GAP;
}

/** A size's height, or what fits between the menu bar and the bottom of the screen. */
function panelHeight(size, place) {
  const { workArea } = place;
  const room = workArea.y + workArea.height - SCREEN_MARGIN - panelTop(place);
  return Math.min(PANEL_HEIGHTS[size], room);
}

/** The panel's bounds at a height, which is held between the two sizes. */
function panelBounds(height, place) {
  const { tray, workArea } = place;
  return {
    x: clamp(
      Math.round(tray.x + tray.width / 2 - PANEL_WIDTH / 2),
      workArea.x + SCREEN_MARGIN,
      workArea.x + workArea.width - SCREEN_MARGIN - PANEL_WIDTH,
    ),
    y: panelTop(place),
    width: PANEL_WIDTH,
    height: clamp(
      Math.round(height),
      panelHeight('compact', place),
      panelHeight('expanded', place),
    ),
  };
}

function nearestPanelSize(height, place) {
  const middle = (panelHeight('compact', place) + panelHeight('expanded', place)) / 2;
  return height > middle ? 'expanded' : 'compact';
}

module.exports = {
  nearestPanelSize,
  panelBounds,
  panelHeight,
  panelPlace,
  PANEL_HEIGHTS,
  PANEL_WIDTH,
};
