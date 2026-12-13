// The toolbar of a selection of several frames: how many, then align and
// distribute. It stands over the selection's box where the selected frame's
// toolbar stands over its frame (toolbarPlacement.ts), follows pan and zoom
// at screen size, and steps aside while a drag holds the frames. Like the
// frame's toolbar it is one tab stop whose tools the arrows walk.

import { createElement, useState, useSyncExternalStore, type KeyboardEvent } from 'react';
import {
  AlignEdgeLeft,
  AlignMiddleX,
  AlignEdgeRight,
  AlignEdgeTop,
  AlignMiddleY,
  AlignEdgeBottom,
  DistributeHorizontal,
  DistributeVertical,
  type IconComponent,
} from '@droidex/icons';
import { boundsOf, type AlignEdge, type DistributeAxis } from '@droidex/protocol';
import { Tool, ToolDivider } from './BoardTool';
import type { PlacedFrame, Point, Viewport } from './canvasGeometry';
import type { CanvasMotion } from './canvasMotion';
import { nextTool } from './boardKeys';
import { ToolbarShell } from './FrameToolbar';
import type { HeldFrames } from './heldFrames';
import { toolbarRoom } from './toolbarPlacement';

const ALIGN_ACTIONS: { edge: AlignEdge; label: string; icon: IconComponent }[] = [
  {
    edge: 'left',
    label: 'Align left edges',
    icon: AlignEdgeLeft,
  },
  {
    edge: 'centerX',
    label: 'Align horizontal centres',
    icon: AlignMiddleX,
  },
  {
    edge: 'right',
    label: 'Align right edges',
    icon: AlignEdgeRight,
  },
  {
    edge: 'top',
    label: 'Align top edges',
    icon: AlignEdgeTop,
  },
  {
    edge: 'centerY',
    label: 'Align vertical centres',
    icon: AlignMiddleY,
  },
  {
    edge: 'bottom',
    label: 'Align bottom edges',
    icon: AlignEdgeBottom,
  },
];

const DISTRIBUTE_ACTIONS: { axis: DistributeAxis; label: string; icon: IconComponent }[] = [
  {
    axis: 'horizontal',
    label: 'Space evenly across',
    icon: DistributeHorizontal,
  },
  {
    axis: 'vertical',
    label: 'Space evenly down',
    icon: DistributeVertical,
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
        {ALIGN_ACTIONS.map(({ edge, label, icon }) => (
          <Tool
            key={edge}
            label={label}
            tip={label}
            roving={roving(edge)}
            onClick={() => {
              onAlign(edge);
            }}
          >
            {createElement(icon, { className: 'size-icon-md' })}
          </Tool>
        ))}
        <ToolDivider />
        {DISTRIBUTE_ACTIONS.map(({ axis, label, icon }) => (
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
            {createElement(icon, { className: 'size-icon-md' })}
          </Tool>
        ))}
      </ToolbarShell>
    </div>
  );
}
