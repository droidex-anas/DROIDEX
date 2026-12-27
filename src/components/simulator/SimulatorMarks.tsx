import { useEffect, useRef, useState, type PointerEvent } from 'react';
import type {
  BrowserBox,
  DesignStrokePoint,
  SimulatorElement,
  SimulatorState,
} from '@droidex/protocol';
import { DesignQuickPrompt, useDesignQuickPrompt } from '../browser/DesignQuickPrompt';
import { designMarkColor } from '../browser/designMarks';
import { useElementSize } from '../browser/useElementSize';
import { Notice } from '../ui/Notice';
import type { MarkMode, useSimulatorMarks } from './useSimulatorMarks';

// A press that moves less than this is a click.
const MIN_DRAG = 6;

const boxAround = (points: DesignStrokePoint[]): BrowserBox => {
  const x = Math.min(...points.map((point) => point.x));
  const y = Math.min(...points.map((point) => point.y));
  return {
    x,
    y,
    width: Math.max(...points.map((point) => point.x)) - x,
    height: Math.max(...points.map((point) => point.y)) - y,
  };
};

/** The smallest element under the point, which is the one the user means. */
function elementAt(elements: SimulatorElement[], { x, y }: DesignStrokePoint) {
  return elements
    .filter(
      ({ box }) => x >= box.x && x <= box.x + box.width && y >= box.y && y <= box.y + box.height,
    )
    .sort((a, b) => a.box.width * a.box.height - b.box.width * b.box.height)
    .at(0);
}

/** Lies over the screen while the user marks it, so that nothing reaches the phone. */
export function SimulatorMarks({
  state: { appSessionId, device },
  screen,
  mode,
  marking,
  onStepBack,
  onOpenSource,
}: {
  state: SimulatorState;
  screen: NonNullable<SimulatorState['screen']>;
  mode: Exclude<MarkMode, 'off'>;
  marking: ReturnType<typeof useSimulatorMarks>;
  onStepBack: () => void;
  onOpenSource?: (file: string, line: number) => void;
}) {
  const surfaceRef = useRef<HTMLDivElement>(null);
  const size = useElementSize(surfaceRef);
  const [hovered, setHovered] = useState<SimulatorElement | null>(null);
  const [path, setPath] = useState<DesignStrokePoint[]>([]);
  const { elements, outlines, problem } = marking;
  const color = designMarkColor();
  const scale = size.width / screen.width;
  const quick = useDesignQuickPrompt({
    appSessionId,
    surfaceId: device?.udid,
    subscribe: marking.subscribe,
    designMode: true,
    // Each sketch is whole once the pointer lifts, so the box can open at once.
    drawing: false,
    marks: marking.marks,
  });
  const prompted = outlines.find(({ id }) => id === quick.prompt?.anchorId);

  useEffect(() => {
    surfaceRef.current?.focus({ preventScroll: true });
  }, []);
  useEffect(() => {
    setHovered(null);
  }, [elements]);

  const pointOf = (event: PointerEvent<HTMLElement>): DesignStrokePoint => {
    const bounds = event.currentTarget.getBoundingClientRect();
    const within = (value: number, most: number) => Math.min(most, Math.max(0, value));
    return {
      x: within(((event.clientX - bounds.left) / bounds.width) * screen.width, screen.width),
      y: within(((event.clientY - bounds.top) / bounds.height) * screen.height, screen.height),
    };
  };
  const finish = () => {
    if (path.length === 0) return;
    setPath([]);
    const box = boxAround(mode === 'draw' ? path : [path[0], path[path.length - 1]]);
    const isDrag = Math.max(box.width, box.height) >= MIN_DRAG;
    if (mode === 'draw') {
      if (isDrag) void marking.pick({ box, strokes: [path] });
    } else if (isDrag) void marking.pick({ box });
    else {
      const element = elements && elementAt(elements, path[0]);
      if (element) void marking.pick({ box: element.box, element });
    }
  };
  // The arrow keys go through the elements in the order the app has them.
  const step = (by: number) => {
    if (!elements?.length) return;
    const at = elements.findIndex(({ ref }) => ref === hovered?.ref);
    const next = at < 0 ? (by > 0 ? 0 : elements.length - 1) : at + by;
    setHovered(elements[(next + elements.length) % elements.length]);
  };
  const place = (box: BrowserBox) => ({
    left: box.x * scale,
    top: box.y * scale,
    width: box.width * scale,
    height: box.height * scale,
  });
  const dragged =
    mode === 'mark' && path.length > 1 ? boxAround([path[0], path[path.length - 1]]) : null;
  const aim = dragged ?? (mode === 'mark' ? hovered?.box : undefined);

  return (
    <>
      <div
        ref={surfaceRef}
        data-marking=""
        role="application"
        aria-label="Mark the screen. Arrow keys choose an element and Return marks it."
        tabIndex={0}
        className="absolute inset-0 cursor-crosshair touch-none overflow-hidden"
        onPointerDown={(event) => {
          if (event.button !== 0) return;
          event.currentTarget.setPointerCapture(event.pointerId);
          setPath([pointOf(event)]);
        }}
        onPointerMove={(event) => {
          const point = pointOf(event);
          if (path.length > 0) setPath([...path, point]);
          else setHovered((elements && elementAt(elements, point)) ?? null);
        }}
        onPointerUp={finish}
        onPointerCancel={() => {
          setPath([]);
        }}
        onPointerLeave={() => {
          setHovered(null);
        }}
        onKeyDown={(event) => {
          if (event.metaKey || event.ctrlKey || event.altKey) return;
          if (event.key === 'Escape') onStepBack();
          else if (event.key === 'ArrowDown' || event.key === 'ArrowRight') step(1);
          else if (event.key === 'ArrowUp' || event.key === 'ArrowLeft') step(-1);
          else if (event.key === 'Enter' && hovered)
            void marking.pick({ box: hovered.box, element: hovered });
          else return;
          event.preventDefault();
          event.stopPropagation();
        }}
      >
        {aim && (
          <div
            className="pointer-events-none absolute rounded-md"
            style={{
              ...place(aim),
              outline: `1px solid ${color}`,
              backgroundColor: `color-mix(in srgb, ${color} 12%, transparent)`,
            }}
          />
        )}
        <svg
          aria-hidden="true"
          viewBox={`0 0 ${String(screen.width)} ${String(screen.height)}`}
          className="pointer-events-none absolute inset-0 h-full w-full"
          fill="none"
          stroke={color}
          strokeWidth={3}
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          {[
            ...outlines.flatMap(({ reference }) => reference.anchor.strokes ?? []),
            ...(mode === 'draw' && path.length > 0 ? [path] : []),
          ].map((stroke, index) => (
            <polyline
              key={index}
              points={stroke.map(({ x, y }) => `${String(x)},${String(y)}`).join(' ')}
            />
          ))}
        </svg>
        {outlines.map(
          ({ id, number, box, reference }) =>
            box && (
              <div
                key={id}
                className="pointer-events-none absolute rounded-md"
                style={{
                  ...place(box),
                  ...(!reference.anchor.strokes && { outline: `2px solid ${color}` }),
                }}
              >
                <span
                  className="absolute left-0 top-0 flex h-4 min-w-4 -translate-y-full items-center justify-center rounded-full px-1 text-caption tabular-nums text-bg"
                  style={{ backgroundColor: color }}
                >
                  {number}
                </span>
              </div>
            ),
        )}
        <span role="status" className="sr-only">
          {hovered && (hovered.label ?? hovered.role)}
        </span>
      </div>
      {mode === 'mark' && !elements && (
        <div className="pointer-events-none absolute inset-x-3 bottom-3 flex justify-center">
          <Notice problem={problem !== null}>{problem ?? 'Reading the screen'}</Notice>
        </div>
      )}
      <DesignQuickPrompt
        quick={quick}
        page={{ left: 0, top: 0, width: size.width, height: size.height, scale }}
        floor={size.height}
        source={prompted?.reference.source}
        onOpenSource={onOpenSource}
      />
    </>
  );
}
