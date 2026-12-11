// The board's own tools, floating on it the way a design tool's do: one
// toolbar centred along the board's bottom with Select, Interact, Edit element
// and Design, the annotation tools, then Components and Import from Figma; the
// zoom bar at the bottom left, which alone holds Fit; and while the side panel
// is closed, its toggle at the top left. A selection's own tools stand over
// it (FrameToolbar.tsx, SelectionToolbar.tsx). Every control works on the
// board behind it, and each names its keyboard shortcut.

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
import { COMPONENTS_KEY_LABEL, LAYERS_KEY_LABEL, type SidePanelTab } from './boardKeys';
import type { BoardStage } from './boardStage';
import { Tool, ToolDivider } from './BoardTool';
import type { BoardMode } from './canvasState';
import { ZoomControl, type ZoomCommand } from './ZoomControl';

/** The panel beside the board: the tab it shows, null while closed, and the tools' way to show a tab or close it. */
export interface SidePanelToggle {
  shown: SidePanelTab | null;
  onToggle: (tab: SidePanelTab) => void;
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
  /** Absent where the board has no panel beside it. */
  side?: SidePanelToggle;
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
  side,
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
      {side?.shown === null && (
        <div className="canvas-panel-toggle">
          <Tool
            label="Layers"
            tip={`Layers  ${LAYERS_KEY_LABEL}`}
            tipSide="bottom"
            expanded={false}
            onClick={() => {
              side.onToggle('layers');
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
          {(side !== undefined || onImportFigma !== undefined) && (
            <>
              <ToolDivider />
              <div role="group" aria-label="Insert" className="canvas-toolbar-group">
                {side && (
                  <Tool
                    label="Components"
                    tip={`Components  ${COMPONENTS_KEY_LABEL}`}
                    expanded={side.shown === 'components'}
                    onClick={() => {
                      side.onToggle('components');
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
