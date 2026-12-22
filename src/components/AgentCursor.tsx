import design from './browser/browserAgentCursorDesign.json';

const ARTWORK = design.styles.droidex;
// The glyph's tip, where the agent points, as a share of the artwork's box.
const TIP = {
  x: design.hotspot.x / design.viewBoxSize,
  y: design.hotspot.y / design.viewBoxSize,
};

/**
 * An agent's pointer, its tip on the origin of whatever places it. While the
 * agent works it rocks about its tip. Its name is beside it, in the colour the
 * agent was given or else DROIDEX's own.
 */
export function AgentCursor({
  size,
  working,
  agent,
}: {
  size: number;
  working: boolean;
  agent: { name: string; color?: string };
}) {
  return (
    <>
      <svg
        viewBox={`0 0 ${String(design.viewBoxSize)} ${String(design.viewBoxSize)}`}
        width={size}
        height={size}
        className={`absolute block ${working ? 'agent-cursor-tilt' : ''}`}
        style={{
          left: -TIP.x * size,
          top: -TIP.y * size,
          filter: agent.color ? undefined : ARTWORK.overlayFilter,
          transformOrigin: `${String(TIP.x * 100)}% ${String(TIP.y * 100)}%`,
        }}
      >
        <path
          d={design.path}
          style={{ fill: agent.color ?? ARTWORK.fill }}
          fillOpacity={ARTWORK.fillOpacity}
          stroke={ARTWORK.stroke}
          strokeWidth={design.strokeWidth}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
      <span
        className="agent-cursor-name absolute left-3 top-3.5 max-w-48 truncate rounded-xs px-1.5 py-px text-label text-on-presence"
        style={{ background: agent.color ?? ARTWORK.fill }}
      >
        {agent.name}
      </span>
    </>
  );
}
