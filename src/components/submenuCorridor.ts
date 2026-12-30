export interface Point {
  x: number;
  y: number;
}

export interface Rect {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

// Vertical forgiveness on the side panel's near corners so a diagonal glide
// near the top or bottom row never clips outside the triangle.
const CORNER_PAD_PX = 8;

function cross(a: Point, b: Point, c: Point): number {
  return (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
}

function pointInTriangle(p: Point, a: Point, b: Point, c: Point): boolean {
  const d1 = cross(p, a, b);
  const d2 = cross(p, b, c);
  const d3 = cross(p, c, a);
  const hasNeg = d1 < 0 || d2 < 0 || d3 < 0;
  const hasPos = d1 > 0 || d2 > 0 || d3 > 0;
  return !(hasNeg && hasPos);
}

/**
 * True when `point` lies on a path from `origin` (the submenu trigger row)
 * into `panelRect`, whether the panel sits to the right or flipped left.
 */
export function inSubmenuCorridor(point: Point, origin: Point, panelRect: Rect): boolean {
  const top = panelRect.top - CORNER_PAD_PX;
  const bottom = panelRect.bottom + CORNER_PAD_PX;

  if (panelRect.left >= origin.x) {
    if (point.x < origin.x) return false;
    if (point.x >= panelRect.left) return point.y >= top && point.y <= bottom;
    return pointInTriangle(
      point,
      origin,
      { x: panelRect.left, y: top },
      { x: panelRect.left, y: bottom },
    );
  }

  if (panelRect.right <= origin.x) {
    if (point.x > origin.x) return false;
    if (point.x <= panelRect.right) return point.y >= top && point.y <= bottom;
    return pointInTriangle(
      point,
      origin,
      { x: panelRect.right, y: top },
      { x: panelRect.right, y: bottom },
    );
  }

  return false;
}
