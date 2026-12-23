const VIEW_BOX = 512;
// The glyph's tip, where the agent points, as a share of its box.
const TIP = { x: 146 / VIEW_BOX, y: 72 / VIEW_BOX };
const GLYPH =
  'M 160.892 65.449 C 145.180 69.783, 132.238 83.825, 128.785 100.288 C 127.843 104.782, 128.973 133.054, 135.216 261.120 C 142.402 408.521, 142.904 416.797, 144.980 422.282 C 154.510 447.465, 186.776 456.153, 206.451 438.834 C 209.012 436.580, 223.259 418.638, 238.110 398.964 C 271.045 355.333, 276.635 349.574, 293.450 341.950 C 307.320 335.661, 306.643 335.726, 365 335.086 L 418.500 334.500 425.201 331.326 C 433.739 327.281, 440.291 320.724, 444.313 312.201 C 450.470 299.153, 448.157 282.141, 438.778 271.485 C 434.810 266.978, 204.811 76.345, 196.500 70.676 C 187.675 64.656, 172.074 62.366, 160.892 65.449';

/**
 * An agent at work on a frame: a pointer in the agent's own colour, its tip on
 * the origin of whatever places it, rocking about that tip, with its name.
 */
export function CanvasAgentCursor({ size, name }: { size: number; name: string }) {
  return (
    <>
      <svg
        viewBox={`0 0 ${String(VIEW_BOX)} ${String(VIEW_BOX)}`}
        width={size}
        height={size}
        className="canvas-agent-cursor absolute block"
        style={{
          left: -TIP.x * size,
          top: -TIP.y * size,
          transformOrigin: `${String(TIP.x * 100)}% ${String(TIP.y * 100)}%`,
        }}
      >
        <path d={GLYPH} style={{ fill: 'var(--worker)' }} />
      </svg>
      <span
        className="absolute left-3 top-3.5 max-w-48 truncate rounded-xs px-1.5 py-px text-label text-on-presence"
        style={{ background: 'var(--worker)' }}
      >
        {name}
      </span>
    </>
  );
}
