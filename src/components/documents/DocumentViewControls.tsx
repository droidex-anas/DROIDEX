import { useRef, useState } from 'react';
import { Columns, List, Minus, Plus, Type } from '@droidex/icons';
import { Button } from '../ui/Button';
import { Popover } from '../ui/Popover';
import { Tooltip } from '../ui/Tooltip';
import { cn } from '../ui/cn';
import { ITEM_HIGHLIGHT, ITEM_ROW } from '../ui/Menu';
import {
  DOC_FONT_LABEL,
  DOC_WIDTH_LABEL,
  type DocFontStyle,
  type DocPageWidth,
  type DocScale,
  type MarkdownHeadingItem,
} from './docPreferences';

interface DocumentViewControlsProps {
  scale: DocScale;
  width: DocPageWidth;
  fontStyle: DocFontStyle;
  canZoomOut: boolean;
  canZoomIn: boolean;
  onZoomOut: () => void;
  onZoomIn: () => void;
  onResetZoom: () => void;
  onCycleWidth: () => void;
  onCycleFontStyle?: () => void;
  headings?: readonly MarkdownHeadingItem[];
  onSelectHeading?: (heading: MarkdownHeadingItem) => void;
  showWidth?: boolean;
  showFontStyle?: boolean;
  showOutline?: boolean;
  tooltipPlacement?: 'top' | 'bottom';
  className?: string;
}

export function DocumentViewControls({
  scale,
  width,
  fontStyle,
  canZoomOut,
  canZoomIn,
  onZoomOut,
  onZoomIn,
  onResetZoom,
  onCycleWidth,
  onCycleFontStyle,
  headings = [],
  onSelectHeading,
  showWidth = true,
  showFontStyle = false,
  showOutline = false,
  tooltipPlacement = 'bottom',
  className,
}: DocumentViewControlsProps) {
  const outlineBtnRef = useRef<HTMLButtonElement>(null);
  const [outlineOpen, setOutlineOpen] = useState(false);

  const scalePercent = `${String(Math.round(scale * 100))}%`;

  return (
    <div className={cn('flex shrink-0 select-none items-center gap-1', className)}>
      {showOutline && onSelectHeading && (
        <>
          <Tooltip label="Document outline" placement={tooltipPlacement} disabled={outlineOpen}>
            <Button
              ref={outlineBtnRef}
              variant="ghost"
              size="sm"
              icon={List}
              aria-label="Document outline"
              onClick={() => {
                setOutlineOpen((prev) => !prev);
              }}
            />
          </Tooltip>
          <Popover
            open={outlineOpen}
            anchorRef={outlineBtnRef}
            label="Document outline"
            placement="bottom-start"
            width={240}
            onClose={() => {
              setOutlineOpen(false);
            }}
            className="p-1.5"
          >
            <div className="px-2 py-1 text-caption font-medium text-muted">Outline</div>
            {headings.length === 0 ? (
              <p className="px-2 py-2 text-caption text-muted">No headings in this document.</p>
            ) : (
              <div className="-mr-1.5 max-h-72 overflow-y-auto">
                {headings.map((item) => (
                  <button
                    key={`${String(item.line)}-${item.text}`}
                    type="button"
                    onClick={() => {
                      onSelectHeading(item);
                      setOutlineOpen(false);
                    }}
                    className={cn(
                      ITEM_ROW,
                      ITEM_HIGHLIGHT.pointer,
                      'cursor-pointer text-primary',
                      item.level === 2 && 'pl-4',
                      item.level === 3 && 'pl-6',
                    )}
                  >
                    <span className="min-w-0 truncate">{item.text}</span>
                  </button>
                ))}
              </div>
            )}
          </Popover>
        </>
      )}

      <div className="flex items-center rounded-md bg-surface/70 p-0.5">
        <Tooltip label="Decrease text size" placement={tooltipPlacement}>
          <Button
            variant="ghost"
            size="sm"
            icon={Minus}
            aria-label="Decrease text size"
            disabled={!canZoomOut}
            onClick={onZoomOut}
            className="size-control-sm px-0"
          />
        </Tooltip>
        <Tooltip label="Reset text size to 100%" placement={tooltipPlacement}>
          <button
            type="button"
            onClick={onResetZoom}
            aria-label={`Text size ${scalePercent}, click to reset`}
            className="h-control-sm cursor-pointer rounded-md px-1.5 text-caption tabular-nums text-secondary transition-colors hover:bg-elevated hover:text-primary"
          >
            {scalePercent}
          </button>
        </Tooltip>
        <Tooltip label="Increase text size" placement={tooltipPlacement}>
          <Button
            variant="ghost"
            size="sm"
            icon={Plus}
            aria-label="Increase text size"
            disabled={!canZoomIn}
            onClick={onZoomIn}
            className="size-control-sm px-0"
          />
        </Tooltip>
      </div>

      {showWidth && (
        <Tooltip
          label={`Page width: ${DOC_WIDTH_LABEL[width]} (click to cycle)`}
          placement={tooltipPlacement}
        >
          <Button
            variant="ghost"
            size="sm"
            icon={Columns}
            aria-label={`Page width: ${DOC_WIDTH_LABEL[width]}`}
            className="[@container(max-width:419px)]:min-w-0"
            labelClassName="[@container(max-width:419px)]:hidden"
            onClick={onCycleWidth}
          >
            {DOC_WIDTH_LABEL[width]}
          </Button>
        </Tooltip>
      )}

      {showFontStyle && onCycleFontStyle && (
        <Tooltip
          label={`Font: ${DOC_FONT_LABEL[fontStyle]} (click to cycle)`}
          placement={tooltipPlacement}
        >
          <Button
            variant="ghost"
            size="sm"
            icon={Type}
            aria-label={`Font: ${DOC_FONT_LABEL[fontStyle]}`}
            className="[@container(max-width:419px)]:min-w-0"
            labelClassName="[@container(max-width:419px)]:hidden"
            onClick={onCycleFontStyle}
          >
            {DOC_FONT_LABEL[fontStyle]}
          </Button>
        </Tooltip>
      )}
    </div>
  );
}
