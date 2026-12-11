// The zoom bar at the board's bottom left: out and in, the zoom as a field to
// type a percentage into, the menu of zoom commands with their keys, and Fit.
// Everything about the view is here and nowhere else.

import { useLayoutEffect, useRef, useState } from 'react';
import { ChevronUp, Maximize, Minus, Plus } from '@droidex/icons';
import { Input } from '../../components/ui/Field';
import { Menu } from '../../components/ui/Menu';
import { useStage, type BoardStage } from './boardStage';
import { Tool, ToolDivider } from './BoardTool';
import { MAX_SCALE, MIN_SCALE } from './canvasGeometry';

/** What the zoom menu and its shortcuts can ask the board to do. */
export type ZoomCommand = 'in' | 'out' | 'fit' | 'selection' | 'actual';

const ZOOM_ACTIONS: { command: ZoomCommand; label: string; hint: string }[] = [
  { command: 'in', label: 'Zoom in', hint: '+' },
  { command: 'out', label: 'Zoom out', hint: '−' },
  { command: 'fit', label: 'Zoom to fit', hint: '⇧1' },
  { command: 'selection', label: 'Zoom to selection', hint: '⇧2' },
  { command: 'actual', label: 'Zoom to 100%', hint: '⇧0' },
];

function formatZoom(scale: number): string {
  return `${String(Math.round(scale * 100))}%`;
}

export function ZoomControl({
  stage,
  hasFrames,
  hasSelection,
  onZoom,
  onZoomTo,
  focusBoard,
}: {
  stage: BoardStage;
  hasFrames: boolean;
  hasSelection: boolean;
  onZoom: (command: ZoomCommand) => void;
  onZoomTo: (scale: number) => void;
  focusBoard: () => void;
}) {
  // Only the zoom limits re-render the bar; the live percentage writes straight to its input.
  const canZoomIn = useStage(stage, (live) => live.scale < MAX_SCALE);
  const canZoomOut = useStage(stage, (live) => live.scale > MIN_SCALE);
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const enabled: Record<ZoomCommand, boolean> = {
    in: canZoomIn,
    out: canZoomOut,
    fit: hasFrames,
    selection: hasSelection,
    actual: true,
  };
  return (
    <div role="group" aria-label="Zoom" className="canvas-zoom">
      <Tool
        label="Zoom out"
        tip="Zoom out  −"
        disabled={!enabled.out}
        onClick={() => {
          onZoom('out');
        }}
      >
        <Minus className="size-icon-md" aria-hidden />
      </Tool>
      <div className="canvas-tool canvas-zoom-value">
        <ZoomField stage={stage} onZoomTo={onZoomTo} focusBoard={focusBoard} />
        <button
          ref={trigger}
          type="button"
          aria-haspopup="menu"
          aria-expanded={open}
          aria-label="Zoom options"
          className="canvas-zoom-menu"
          onClick={() => {
            setOpen((current) => !current);
          }}
        >
          <ChevronUp className="size-icon-sm" aria-hidden />
        </button>
      </div>
      <Tool
        label="Zoom in"
        tip="Zoom in  +"
        disabled={!enabled.in}
        onClick={() => {
          onZoom('in');
        }}
      >
        <Plus className="size-icon-md" aria-hidden />
      </Tool>
      <ToolDivider />
      <Tool
        label="Fit"
        tip="Zoom to fit  ⇧1"
        disabled={!enabled.fit}
        onClick={() => {
          onZoom('fit');
        }}
      >
        <Maximize className="size-icon-md" aria-hidden />
      </Tool>
      <Menu
        open={open}
        onClose={() => {
          setOpen(false);
        }}
        anchorRef={trigger}
        label="Zoom"
        placement="top-start"
        width={208}
      >
        {ZOOM_ACTIONS.map(({ command, label, hint }) => (
          <Menu.Item
            key={command}
            disabled={!enabled[command]}
            onSelect={() => {
              onZoom(command);
            }}
          >
            {label}
            <Menu.Shortcut>{hint}</Menu.Shortcut>
          </Menu.Item>
        ))}
      </Menu>
    </div>
  );
}

/**
 * The zoom as a percentage, typed over: Enter goes there and Escape leaves it
 * as it was, and either hands the keyboard back to the board. While there is
 * no typed draft, stage updates write straight to the input so pinch and wheel
 * zoom commit nothing in React.
 */
function ZoomField({
  stage,
  onZoomTo,
  focusBoard,
}: {
  stage: BoardStage;
  onZoomTo: (scale: number) => void;
  focusBoard: () => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const dirty = useRef(false);
  // Frozen initial readout for static/first paint; live stage updates write straight to the DOM node.
  const [initialZoom] = useState(() => formatZoom(stage.viewport.scale));

  useLayoutEffect(() => {
    const sync = () => {
      if (dirty.current || !input.current) return;
      const shown = formatZoom(stage.viewport.scale);
      if (input.current.value !== shown) {
        input.current.value = shown;
        if (typeof document !== 'undefined' && document.activeElement === input.current) {
          input.current.select();
        }
      }
    };
    sync();
    return stage.subscribe(sync);
  }, [stage]);

  return (
    <Input
      ref={input}
      variant="embedded"
      aria-label="Zoom percentage"
      inputMode="numeric"
      spellCheck={false}
      defaultValue={initialZoom}
      onFocus={(event) => {
        dirty.current = false;
        event.currentTarget.select();
      }}
      onChange={() => {
        dirty.current = true;
      }}
      onBlur={(event) => {
        dirty.current = false;
        event.currentTarget.value = formatZoom(stage.viewport.scale);
      }}
      onKeyDown={(event) => {
        if (event.key !== 'Enter' && event.key !== 'Escape') return;
        event.preventDefault();
        const percent = dirty.current ? Number.parseFloat(event.currentTarget.value) : NaN;
        dirty.current = false;
        if (event.key === 'Enter' && percent > 0) onZoomTo(percent / 100);
        event.currentTarget.value = formatZoom(stage.viewport.scale);
        focusBoard();
      }}
    />
  );
}
