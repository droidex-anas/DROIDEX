// The toolbar of a selection of several frames: how many, then align and
// distribute. It stands over the selection's box where the selected frame's
// toolbar stands over its frame (toolbarPlacement.ts), follows pan and zoom
// at screen size, and steps aside while a drag holds the frames. Like the
// frame's toolbar it is one tab stop whose tools the arrows walk.

import { useState, useSyncExternalStore, type KeyboardEvent, type ReactNode } from 'react';
import { boundsOf, type AlignEdge, type DistributeAxis } from '@droidex/protocol';
import { Tool, ToolDivider } from './BoardTool';
import type { PlacedFrame, Point, Viewport } from './canvasGeometry';
import type { CanvasMotion } from './canvasMotion';
import { nextTool } from './boardKeys';
import { ToolbarShell } from './FrameToolbar';
import type { HeldFrames } from './heldFrames';
import { toolbarRoom } from './toolbarPlacement';

/** A guide line with two bars sitting against it: every align glyph in one shape. */
function guided(guide: string, bars: ReactNode[]): ReactNode {
  return (
    <>
      <path d={guide} stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
      {bars}
    </>
  );
}

function bar(x: number, y: number, width: number, height: number): ReactNode {
  return (
    <rect
      key={`${String(x)}-${String(y)}`}
      x={x}
      y={y}
      width={width}
      height={height}
      rx="1.5"
      fill="currentColor"
    />
  );
}

const ALIGN_ACTIONS: { edge: AlignEdge; label: string; glyph: ReactNode }[] = [
  {
    edge: 'left',
    label: 'Align left edges',
    glyph: guided('M4 3V21', [bar(5, 6, 12, 4), bar(5, 14, 7, 4)]),
  },
  {
    edge: 'centerX',
    label: 'Align horizontal centres',
    glyph: guided('M12 3V21', [bar(6, 6, 12, 4), bar(8.5, 14, 7, 4)]),
  },
  {
    edge: 'right',
    label: 'Align right edges',
    glyph: guided('M20 3V21', [bar(7, 6, 12, 4), bar(12, 14, 7, 4)]),
  },
  {
    edge: 'top',
    label: 'Align top edges',
    glyph: guided('M3 4H21', [bar(6, 5, 4, 12), bar(14, 5, 4, 7)]),
  },
  {
    edge: 'centerY',
    label: 'Align vertical centres',
    glyph: guided('M3 12H21', [bar(6, 6, 4, 12), bar(14, 8.5, 4, 7)]),
  },
  {
    edge: 'bottom',
    label: 'Align bottom edges',
    glyph: guided('M3 20H21', [bar(6, 7, 4, 12), bar(14, 12, 4, 7)]),
  },
];

const DISTRIBUTE_ACTIONS: { axis: DistributeAxis; label: string; glyph: ReactNode }[] = [
  {
    axis: 'horizontal',
    label: 'Space evenly across',
    glyph: [bar(4, 5, 3, 14), bar(10.5, 5, 3, 14), bar(17, 5, 3, 14)],
  },
  {
    axis: 'vertical',
    label: 'Space evenly down',
    glyph: [bar(5, 4, 14, 3), bar(5, 10.5, 14, 3), bar(5, 17, 14, 3)],
  },
];

type SelectionTool = AlignEdge | DistributeAxis;

export function SelectionToolbar({
  drawn,
  selectedFrameIds,
  viewport,
  size,
  held,
  motion,
  onAlign,
  onDistribute,
}: {
  /** Where the board draws each frame. */
  drawn: readonly PlacedFrame[];
  selectedFrameIds: readonly string[];
  /** Where the view last settled, which the bar is placed for. */
  viewport: Viewport;
  /** The part of the board no panel covers, which the bar keeps to. */
  size: Point;
  held: HeldFrames;
  /** Spec §11's timings; the bar reveals on the popover token. */
  motion: CanvasMotion;
  onAlign: (edge: AlignEdge) => void;
  onDistribute: (axis: DistributeAxis) => void;
}) {
  const heldIds = useSyncExternalStore(held.subscribe, held.readHeld, held.readHeld);
  const [focusedTool, setFocusedTool] = useState<SelectionTool | null>(null);
  const count = selectedFrameIds.length;
  const bounds = boundsOf(
    drawn.filter(({ designId }) => selectedFrameIds.includes(designId)).map(({ rect }) => rect),
  );
  if (count < 2 || heldIds.length > 0 || bounds === null) return null;
  // Two frames have no space between them to spread.
  const canDistribute = count >= 3;
  // The tools the arrows walk; a disabled one takes no focus.
  const tools: SelectionTool[] = [
    ...ALIGN_ACTIONS.map(({ edge }) => edge),
    ...(canDistribute ? DISTRIBUTE_ACTIONS.map(({ axis }) => axis) : []),
  ];
  const tabStop = focusedTool !== null && tools.includes(focusedTool) ? focusedTool : tools[0];
  const roving = (id: SelectionTool) => ({
    'data-tool': id,
    tabIndex: id === tabStop ? 0 : -1,
    onFocus: () => {
      setFocusedTool(id);
    },
  });
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const next = nextTool(tools, tabStop, event.key);
    if (next === null) return;
    event.preventDefault();
    event.stopPropagation();
    event.currentTarget.querySelector<HTMLElement>(`[data-tool="${next}"]`)?.focus();
  };
  return (
    <div
      // Its keys are the board's, as the board's own tools' are.
      data-board-controls
      className="canvas-selection-tools"
      style={{ left: bounds.x, top: bounds.y, width: bounds.width, height: bounds.height }}
    >
      <ToolbarShell
        room={toolbarRoom(viewport, drawn, selectedFrameIds, size)}
        motion={motion}
        label="Selection actions"
        onKeyDown={onKeyDown}
      >
        <span className="canvas-bar-label">{count} frames</span>
        <ToolDivider />
        {ALIGN_ACTIONS.map(({ edge, label, glyph }) => (
          <Tool
            key={edge}
            label={label}
            tip={label}
            roving={roving(edge)}
            onClick={() => {
              onAlign(edge);
            }}
          >
            <Glyph>{glyph}</Glyph>
          </Tool>
        ))}
        <ToolDivider />
        {DISTRIBUTE_ACTIONS.map(({ axis, label, glyph }) => (
          <Tool
            key={axis}
            label={label}
            tip={label}
            disabled={!canDistribute}
            roving={roving(axis)}
            onClick={() => {
              onDistribute(axis);
            }}
          >
            <Glyph>{glyph}</Glyph>
          </Tool>
        ))}
      </ToolbarShell>
    </div>
  );
}

function Glyph({ children }: { children: ReactNode }) {
  return (
    <svg viewBox="0 0 24 24" className="size-icon-md" fill="none" aria-hidden>
      {children}
    </svg>
  );
}
