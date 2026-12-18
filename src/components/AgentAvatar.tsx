// AgentAvatar — a subagent's pixel-creature identity. While the agent is
// working, three staggered diagonal HTML opacity bands ripple across the lit
// cells on the compositor thread; otherwise the creature sits still.
import { CREATURE_CELLS as CELLS, pixelCreature } from '../lib/pixelCreature';

const DIAGONAL_BANDS = 3;
const BAND_STAGGER_MS = 160;

export function AgentAvatar({
  seed,
  size = 16,
  working = false,
}: {
  seed: string;
  size?: number;
  working?: boolean;
}) {
  const { grid, color } = pixelCreature(seed);
  const px = size / CELLS;
  // Cells overlap by 0.4px so no hairline seams show between lit pixels.
  const rects = grid.flatMap((row, r) =>
    row.flatMap((on, c) => (on ? [{ key: `${String(r)}-${String(c)}`, r, c }] : [])),
  );
  const renderSvg = (cells: typeof rects, className: string) => (
    <svg
      width={size}
      height={size}
      viewBox={`0 0 ${String(size)} ${String(size)}`}
      className={className}
      aria-hidden
    >
      {cells.map(({ key, r, c }) => (
        <rect
          key={key}
          x={c * px}
          y={r * px}
          width={px + 0.4}
          height={px + 0.4}
          rx={0.6}
          fill={color}
        />
      ))}
    </svg>
  );

  if (!working) return renderSvg(rects, 'block');

  const bands: (typeof rects)[] = Array.from({ length: DIAGONAL_BANDS }, () => []);
  const maxDiagonal = CELLS * 2 - 1;
  for (const rect of rects) {
    const band = Math.min(
      DIAGONAL_BANDS - 1,
      Math.floor(((rect.r + rect.c) * DIAGONAL_BANDS) / maxDiagonal),
    );
    bands[band].push(rect);
  }

  return (
    <span
      className="relative inline-block shrink-0 align-middle"
      style={{ width: size, height: size }}
      aria-hidden
    >
      {renderSvg(rects, 'agent-avatar-base block')}
      {bands.map((cells, band) =>
        cells.length > 0 ? (
          <span
            key={band}
            className="agent-avatar-sheen pointer-events-none absolute inset-0"
            style={{ animationDelay: `${String(band * BAND_STAGGER_MS)}ms` }}
          >
            {renderSvg(cells, 'block')}
          </span>
        ) : null,
      )}
    </span>
  );
}
