// The board's own tools, floating on it the way a design tool's do: one
// toolbar centred along the board's bottom with Select, Interact, Edit element
// and Design, the annotation tools, then Components and Import from Figma; the
// zoom bar at the bottom left, which alone holds Fit; and the Layers toggle at
// the top left. Layers and Components show in the chat column's tabs. A
// selection's own tools stand over it (FrameToolbar.tsx, SelectionToolbar.tsx).
// Every control works on the board behind it, and each names its keyboard
// shortcut.

import { memo, type ReactNode } from 'react';
import {
  Component,
  Figma,
  MousePointer,
  MousePointerSquareDashed,
  PanelLeft,
  Play,
  SlidersHorizontal,
} from '@droidex/icons';
import { ALT_MODIFIER_LABEL, PRIMARY_MODIFIER_LABEL } from '../../lib/shortcuts';
import { COLUMN_KEY_LABELS, type ColumnTab } from './boardKeys';
import type { BoardStage } from './boardStage';
import { Tool, ToolDivider } from './BoardTool';
import type { BoardMode } from './canvasState';
import { ZoomControl, type ZoomCommand } from './ZoomControl';

/** The chat column's tab, and the way to show Layers or Components there, or the chat again from the tab showing. */
export interface ColumnToggle {
  shown: ColumnTab;
  onToggle: (tab: ColumnTab) => void;
}

export interface BoardControlsProps {
  /** The live view, whose zoom the zoom bar reads out. */
  stage: BoardStage;
  mode: BoardMode;
  hasSelection: boolean;
  /** A board with no frames has nothing to interact with or fit. */
  hasFrames: boolean;
  /** Design points a chat's next prompt at elements, so only the chat's own canvas offers it. */
  canDesign: boolean;
  onMode: (mode: BoardMode) => void;
  onZoom: (command: ZoomCommand) => void;
  /** A zoom typed as a percentage, as a scale. */
  onZoomTo: (scale: number) => void;
  /** Hands the keyboard back to the board, as a typed zoom does once it is done. */
  focusBoard: () => void;
  /** The toolbar's annotation group, which the board owns. */
  annotationTools: ReactNode;
  /** Absent where no chat column shows the board's Layers and Components. */
  column?: ColumnToggle;
  /** Opens Import from Figma; absent where the board cannot take new frames. */
  onImportFigma?: () => void;
}

export const BoardControls = memo(function BoardControls({
  stage,
  mode,
  hasSelection,
  hasFrames,
  canDesign,
  onMode,
  onZoom,
  onZoomTo,
  focusBoard,
  annotationTools,
  column,
  onImportFigma,
}: BoardControlsProps) {
  return (
    <div
      data-board-controls
      // The tools are not background: a pan started here would capture the
      // pointer and the buttons would never see their clicks.
      onPointerDown={(event) => {
        event.stopPropagation();
      }}
    >
      {column && (
        <div className="canvas-layers-toggle">
          <Tool
            label="Layers"
            tip={`Layers  ${COLUMN_KEY_LABELS.layers}`}
            tipSide="bottom"
            expanded={column.shown === 'layers'}
            onClick={() => {
              column.onToggle('layers');
            }}
          >
            <PanelLeft className="size-icon-md" aria-hidden />
          </Tool>
        </div>
      )}

      <div className="canvas-bottom-row">
        <div className="canvas-bottom-start">
          <ZoomControl
            stage={stage}
            hasFrames={hasFrames}
            hasSelection={hasSelection}
            onZoom={onZoom}
            onZoomTo={onZoomTo}
            focusBoard={focusBoard}
          />
        </div>
        <div className="canvas-toolbar">
          <div role="group" aria-label="Board input mode" className="canvas-toolbar-group">
            <Tool
              label="Select"
              tip={`Select  V · Hold ${ALT_MODIFIER_LABEL} to measure`}
              pressed={mode === 'select'}
              onClick={() => {
                onMode('select');
              }}
            >
              <MousePointer className="size-icon-md" aria-hidden />
            </Tool>
            <Tool
              label="Interact"
              tip="Interact  I"
              pressed={mode === 'interact'}
              disabled={!hasFrames}
              onClick={() => {
                onMode('interact');
              }}
            >
              <Play className="size-icon-md" aria-hidden />
            </Tool>
            <Tool
              label="Edit element"
              tip={`Edit element  E · Hold ${ALT_MODIFIER_LABEL} to measure`}
              pressed={mode === 'edit'}
              disabled={!hasFrames}
              onClick={() => {
                onMode('edit');
              }}
            >
              <SlidersHorizontal className="size-icon-md" aria-hidden />
            </Tool>
            {canDesign && (
              <Tool
                label="Design"
                tip="Design  D"
                pressed={mode === 'design'}
                disabled={!hasFrames}
                onClick={() => {
                  onMode('design');
                }}
              >
                <MousePointerSquareDashed className="size-icon-md" aria-hidden />
              </Tool>
            )}
          </div>
          <ToolDivider />
          {annotationTools}
          {(column !== undefined || onImportFigma !== undefined) && (
            <>
              <ToolDivider />
              <div role="group" aria-label="Insert" className="canvas-toolbar-group">
                {column && (
                  <Tool
                    label="Components"
                    tip={`Components  ${COLUMN_KEY_LABELS.components}`}
                    expanded={column.shown === 'components'}
                    onClick={() => {
                      column.onToggle('components');
                    }}
                  >
                    <Component className="size-icon-md" aria-hidden />
                  </Tool>
                )}
                {onImportFigma && (
                  <Tool
                    label="Import from Figma"
                    tip={`Import from Figma · or paste a frame link  ${PRIMARY_MODIFIER_LABEL === '⌘' ? '⌘V' : 'Ctrl+V'}`}
                    onClick={onImportFigma}
                  >
                    <Figma className="size-icon-md" aria-hidden />
                  </Tool>
                )}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
});
