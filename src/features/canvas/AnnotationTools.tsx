// The toolbar's annotation group: Draw, Shapes, Text and Note, each with its
// key, and above the toolbar while a tool is armed or a mark is selected, the
// shape to draw and the colour to draw it in. The colours are the canvas's
// token names, painted from the theme.

import { memo, useState } from 'react';
import {
  Rectangle,
  Ellipse,
  Line,
  DrawArrow,
  StickyNote,
  Freehand,
  Type,
  type IconComponent,
} from '@droidex/icons';
import type { AnnotationColor } from '@droidex/protocol';
import { isShapeTool, type AnnotationTool, type ShapeTool } from './annotationGeometry';
import { Tool, ToolDivider } from './BoardTool';

const COLORS: { color: AnnotationColor; label: string }[] = [
  { color: 'ink', label: 'Ink' },
  { color: 'red', label: 'Red' },
  { color: 'orange', label: 'Orange' },
  { color: 'yellow', label: 'Yellow' },
  { color: 'green', label: 'Green' },
  { color: 'blue', label: 'Blue' },
  { color: 'violet', label: 'Violet' },
];

const SHAPES: { tool: ShapeTool; label: string; key: string; icon: IconComponent }[] = [
  { tool: 'rect', label: 'Rectangle', key: 'R', icon: Rectangle },
  { tool: 'ellipse', label: 'Ellipse', key: 'O', icon: Ellipse },
  { tool: 'line', label: 'Line', key: 'L', icon: Line },
  { tool: 'arrow', label: 'Arrow', key: 'A', icon: DrawArrow },
];

export interface AnnotationToolsProps {
  tool: AnnotationTool | null;
  color: AnnotationColor;
  /** A tool is armed or a mark selected, so a colour has something to apply to. */
  showColors: boolean;
  onTool: (tool: AnnotationTool | null) => void;
  onColor: (color: AnnotationColor) => void;
}

export const AnnotationTools = memo(function AnnotationTools({
  tool,
  color,
  showColors,
  onTool,
  onColor,
}: AnnotationToolsProps) {
  // Shapes arms the shape drawn last, which its keys can change.
  const [lastShape, setLastShape] = useState<ShapeTool>('rect');
  if (isShapeTool(tool) && tool !== lastShape) setLastShape(tool);
  const shape = SHAPES.find((entry) => entry.tool === lastShape) ?? SHAPES[0];
  const toggle = (next: AnnotationTool) => {
    onTool(tool === next ? null : next);
  };
  return (
    <>
      <div role="group" aria-label="Annotate" className="canvas-toolbar-group">
        <Tool
          label="Draw"
          tip="Draw  P"
          pressed={tool === 'draw'}
          onClick={() => {
            toggle('draw');
          }}
        >
          <Freehand className="size-icon-md" aria-hidden />
        </Tool>
        <Tool
          label="Shapes"
          tip={`${shape.label}  ${shape.key}`}
          pressed={isShapeTool(tool)}
          onClick={() => {
            onTool(isShapeTool(tool) ? null : shape.tool);
          }}
        >
          <shape.icon className="size-icon-md" />
        </Tool>
        <Tool
          label="Text"
          tip="Text  T"
          pressed={tool === 'text'}
          onClick={() => {
            toggle('text');
          }}
        >
          <Type className="size-icon-md" />
        </Tool>
        <Tool
          label="Note"
          tip="Note  N"
          pressed={tool === 'note'}
          onClick={() => {
            toggle('note');
          }}
        >
          <StickyNote className="size-icon-md" />
        </Tool>
      </div>

      {showColors && (
        <div className="canvas-tool-options">
          {isShapeTool(tool) && (
            <>
              <div role="group" aria-label="Shape" className="canvas-tool-options-group">
                {SHAPES.map((entry) => (
                  <Tool
                    key={entry.tool}
                    label={entry.label}
                    tip={`${entry.label}  ${entry.key}`}
                    pressed={tool === entry.tool}
                    onClick={() => {
                      onTool(entry.tool);
                    }}
                  >
                    <entry.icon className="size-icon-md" />
                  </Tool>
                ))}
              </div>
              <ToolDivider />
            </>
          )}
          <div role="group" aria-label="Colour" className="canvas-tool-options-group">
            {COLORS.map((entry) => (
              <Tool
                key={entry.color}
                label={entry.label}
                tip={entry.label}
                pressed={color === entry.color}
                onClick={() => {
                  onColor(entry.color);
                }}
              >
                <span
                  aria-hidden
                  className="canvas-swatch"
                  style={{ background: `var(--annotation-${entry.color})` }}
                />
              </Tool>
            ))}
          </div>
        </div>
      )}
    </>
  );
});
