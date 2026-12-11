// A frame's size under it: on a frame selected on its own, with the size menu
// in Select and the handles on every edge and corner that resize it; on any
// other frame, while the pointer is on it.

import { useRef, useState, type PointerEvent } from 'react';
import { ChevronDown } from '@droidex/icons';
import { Tooltip } from '../../components/ui/Tooltip';
import { frameSizeLabel, type FrameHandle, type ResizeHandle } from './canvasGeometry';
import type { BoardMode } from './canvasState';
import { FrameSizeMenu, type FrameSize } from './FrameSizeMenu';
import type { CanvasFrame, FrameRect } from '@droidex/protocol';

/** Edges first, so the corner squares sit above the strips they overlap. */
const HANDLES: readonly ResizeHandle[] = [
  'north',
  'south',
  'east',
  'west',
  'northwest',
  'northeast',
  'southwest',
  'southeast',
];

const CORNERS: ReadonlySet<ResizeHandle> = new Set([
  'northwest',
  'northeast',
  'southwest',
  'southeast',
]);

export function FrameSizing({
  frame,
  rect,
  mode,
  elementPicked,
  onHold,
  onResize,
  onLeave,
}: {
  frame: CanvasFrame;
  rect: FrameRect;
  mode: BoardMode;
  /** Edit is measuring an element instead, under its own outline. */
  elementPicked: boolean;
  onHold: (frame: CanvasFrame, handle: FrameHandle, event: PointerEvent<HTMLElement>) => void;
  onResize: (frame: CanvasFrame, size: FrameSize) => void;
  /** Hands the keyboard back to the frame's label. */
  onLeave: () => void;
}) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const size = frameSizeLabel(rect);
  const resizable = mode === 'select';
  return (
    <>
      {!elementPicked && (
        <div
          className="canvas-frame-size canvas-chrome"
          // The menu portals out, but React still bubbles its presses through
          // here; a press that reached the board would pan and eat the click.
          onPointerDown={(event) => {
            event.stopPropagation();
          }}
        >
          {resizable ? (
            <>
              <Tooltip label="Set size" placement="bottom">
                <button
                  ref={trigger}
                  type="button"
                  aria-haspopup="dialog"
                  aria-expanded={open}
                  className="canvas-size-pill"
                  onKeyDown={(event) => {
                    if (event.key !== 'Escape') return;
                    event.preventDefault();
                    event.stopPropagation();
                    onLeave();
                  }}
                  onClick={() => {
                    setOpen((current) => !current);
                  }}
                >
                  {/* A held frame's resize redraws this text outside React, so it names the button too. */}
                  <span className="sr-only">Size </span>
                  <span data-frame-size-text>{size}</span>
                  <ChevronDown className="size-icon-sm" aria-hidden />
                </button>
              </Tooltip>
              <FrameSizeMenu
                open={open}
                onClose={() => {
                  setOpen(false);
                }}
                anchorRef={trigger}
                rect={rect}
                onResize={(next) => {
                  onResize(frame, next);
                }}
              />
            </>
          ) : (
            <span data-frame-size-text className="canvas-size-pill">
              {size}
            </span>
          )}
        </div>
      )}
      {resizable &&
        HANDLES.map((handle) => (
          <span
            key={handle}
            role="presentation"
            aria-hidden
            data-handle={handle}
            className={`canvas-frame-handle ${CORNERS.has(handle) ? 'canvas-frame-corner' : ''}`}
            onPointerDown={(event) => {
              if (event.button !== 0) return;
              event.stopPropagation();
              onHold(frame, handle, event);
            }}
          />
        ))}
    </>
  );
}

/** A frame that is not selected: its size, shown while the pointer is on the frame. */
export function HoverFrameSize({ rect }: { rect: FrameRect }) {
  return (
    <div aria-hidden data-on-hover className="canvas-frame-size canvas-chrome">
      <span className="canvas-size-pill">{frameSizeLabel(rect)}</span>
    </div>
  );
}
