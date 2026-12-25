import { pixelCreature } from '../../lib/pixelCreature';

const PITCH = 12;
const CELL = 8;
const COLUMNS = 29;
const ROWS = 11;
const WIDTH = COLUMNS * PITCH - (PITCH - CELL);
const HEIGHT = ROWS * PITCH - (PITCH - CELL);

/** The same noise for a seed every time, so the field belongs to its avatar. */
function noise(seed: string): () => number {
  let state = 2166136261;
  for (const character of seed) state = Math.imul(state ^ character.charCodeAt(0), 16777619);
  return () => {
    state = Math.imul(state ^ (state >>> 15), 2246822507) + 0x9e3779b9;
    return (state >>> 0) / 2 ** 32;
  };
}

/**
 * Pixels that thin out around the avatar, on the activity map's own grid and in
 * the avatar's colour. Purely a backdrop: it sits behind the name.
 */
export function ProfileAura({ seed }: { seed: string }) {
  const { color } = pixelCreature(seed);
  const random = noise(seed);
  const pixels = Array.from({ length: COLUMNS * ROWS }, (_, index) => {
    const column = index % COLUMNS;
    const row = Math.floor(index / COLUMNS);
    const distance = Math.hypot(
      (column - (COLUMNS - 1) / 2) / (COLUMNS / 2),
      (row - (ROWS - 1) / 2) / (ROWS / 2),
    );
    const strength = Math.max(0, 1 - distance) * random();
    return { column, row, distance, strength };
  }).filter(({ strength }) => strength > 0.12);
  return (
    <svg
      key={seed}
      aria-hidden="true"
      width={WIDTH}
      height={HEIGHT}
      viewBox={`0 0 ${String(WIDTH)} ${String(HEIGHT)}`}
      className="pointer-events-none absolute left-1/2 top-0 max-w-none -translate-x-1/2"
    >
      {pixels.map(({ column, row, distance, strength }) => (
        <g key={`${String(column)}-${String(row)}`} opacity={strength * 0.5}>
          <rect
            x={column * PITCH}
            y={row * PITCH}
            width={CELL}
            height={CELL}
            rx={2}
            fill={color}
            className="profile-avatar-pixel"
            style={{ animationDelay: `${String(Math.round(distance * 420))}ms` }}
          />
        </g>
      ))}
    </svg>
  );
}
