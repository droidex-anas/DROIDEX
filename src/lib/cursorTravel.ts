interface Point {
  x: number;
  y: number;
}

const FRAME_MS = 1000 / 60;

/** Eases from 0 to 1 the way a hand does, starting and ending at rest. */
function minimumJerk(t: number): number {
  return t ** 3 * (10 - 15 * t + 6 * t ** 2);
}

/**
 * How an agent's cursor travels: along a slight bow, a touch too far, then back
 * onto its point. agent-desktop moves the one over the user's apps this way, so
 * the numbers are its own. The frames shift an element already at the end.
 */
export function cursorTravel(from: Point, to: Point): { frames: Keyframe[]; duration: number } {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const distance = Math.hypot(dx, dy);
  if (distance < 1.5) return { frames: [], duration: 0 };
  // The main process holds the agent's input for the longest of these.
  const duration = Math.min(320, Math.max(90, 40 + 70 * Math.log2(distance / 40 + 1)));
  const bow = Math.min(0.055, 38 / distance);
  const count = Math.ceil(duration / FRAME_MS);
  const frames = Array.from({ length: count + 1 }, (_, index) => {
    const t = index / count;
    const reach = minimumJerk(Math.min(1, t / 0.74));
    const correction = minimumJerk(Math.max(0, (t - 0.62) / 0.38));
    const left = 1.035 * reach - 0.035 * correction - 1;
    const side = bow * Math.sin(Math.PI * t ** 0.8);
    return {
      transform: `translate(${String(dx * left - dy * side)}px, ${String(dy * left + dx * side)}px)`,
    };
  });
  return { frames, duration };
}
