import { useLayoutEffect, useRef, type CSSProperties } from 'react';
import type { AgentCursorLook } from '@droidex/protocol';
import { cursorTravel } from '../lib/cursorTravel';
import { prefersReducedMotion } from '../lib/motion';

/** The very picture the sidecar puts over the user's apps. */
export function cursorPicture(look: AgentCursorLook): string {
  return new URL(`./computer-use/cursors/${look}.png`, import.meta.url).href;
}

/**
 * An agent's cursor with its name, over a web page or a picture of an app. Its
 * tip is on `x` and `y`, CSS lengths in the `agent-cursor-layer` around it, and
 * it travels there from where it last was, or first from a little way off.
 */
export function AgentCursor({
  x,
  y,
  look,
  name,
}: {
  x: string;
  y: string;
  look: AgentCursorLook;
  name: string;
}) {
  const ref = useRef<HTMLSpanElement>(null);
  // As a share of the box, which can change its size in between.
  const last = useRef<{ x: number; y: number } | null>(null);

  useLayoutEffect(() => {
    const cursor = ref.current;
    const box = cursor?.offsetParent;
    if (!cursor || !box?.clientWidth || !box.clientHeight) return;
    const { clientWidth: width, clientHeight: height } = box;
    const to = { x: cursor.offsetLeft, y: cursor.offsetTop };
    const from = last.current
      ? { x: last.current.x * width, y: last.current.y * height }
      : { x: Math.max(0, to.x - 180), y: Math.min(height, to.y + 108) };
    last.current = { x: to.x / width, y: to.y / height };
    if (prefersReducedMotion()) return;
    const { frames, duration } = cursorTravel(from, to);
    cursor.animate(frames, duration);
  }, [x, y]);

  // The styles need its place too, to see how much room the name has.
  const place = { left: x, top: y, '--x': x, '--y': y } as CSSProperties;
  return (
    <span ref={ref} className="agent-cursor absolute" style={place}>
      <img
        src={cursorPicture(look)}
        alt=""
        draggable={false}
        className="agent-cursor-picture absolute max-w-none"
      />
      <span key={name} className="agent-cursor-name absolute truncate text-label">
        {name}
      </span>
    </span>
  );
}
