// Unified A1 interactive spreadsheet grid shared across Library SheetStudioView
// (editable) and right-sidebar CSV/TSV/XLSX FilePreviewPane (read-only).

import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { CircleCheckFilled, Copy, Plus } from '@droidex/icons';
import {
  cellAddress,
  columnIndexToLetter,
  evaluateCellDisplay,
  type CellFormat,
} from '../../features/library/sheetEngine';
import { Button } from '../ui/Button';
import { Tooltip } from '../ui/Tooltip';
import { useEscapeLayer } from '../ui/useEscapeLayer';
import { cn } from '../ui/cn';

export interface SpreadsheetSelection {
  row: number;
  col: number;
}

interface SpreadsheetGridProps {
  grid: string[][];
  readOnly?: boolean;
  selected?: SpreadsheetSelection;
  onSelectChange?: (next: SpreadsheetSelection) => void;
  editing?: boolean;
  onEditingChange?: (editing: boolean) => void;
  formats?: Record<string, CellFormat>;
  onCellChange?: (row: number, col: number, value: string) => void;
  onAddRow?: () => void;
  onAddCol?: () => void;
  bottomPadding?: boolean;
}

export function SpreadsheetGrid({
  grid,
  readOnly = false,
  selected: controlledSelected,
  onSelectChange,
  editing: editingRequested = false,
  onEditingChange,
  formats = {},
  onCellChange,
  onAddRow,
  onAddCol,
  bottomPadding = false,
}: SpreadsheetGridProps) {
  const [internalSelected, setInternalSelected] = useState<SpreadsheetSelection>({
    row: 0,
    col: 0,
  });
  const [copiedCell, setCopiedCell] = useState(false);
  const cellInputRef = useRef<HTMLInputElement>(null);
  const valueBeforeEditRef = useRef('');

  const selected = controlledSelected ?? internalSelected;
  const setSelected = (
    next: SpreadsheetSelection | ((prev: SpreadsheetSelection) => SpreadsheetSelection),
  ) => {
    const resolved = typeof next === 'function' ? next(selected) : next;
    if (onSelectChange) {
      onSelectChange(resolved);
    } else {
      setInternalSelected(resolved);
    }
  };

  const editing = !readOnly && editingRequested;
  const setEditing = (next: boolean) => {
    if (!readOnly) onEditingChange?.(next);
  };

  const copyTimerRef = useRef<number | null>(null);
  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    };
  }, []);

  const rowCount = grid.length;
  const colCount = useMemo(() => {
    let max = 1;
    for (const row of grid) {
      if (row.length > max) max = row.length;
    }
    return max;
  }, [grid]);

  // Evaluate formulas only when grid contents change, never on selection moves.
  const displayGrid = useMemo(() => {
    const pass = { results: new Map<string, string>(), cyclesMet: 0 };
    return grid.map((row, rowIndex) =>
      Array.from({ length: colCount }, (_, colIndex) => {
        const raw = row[colIndex] ?? '';
        return raw.startsWith('=') ? evaluateCellDisplay(grid, rowIndex, colIndex, pass) : raw;
      }),
    );
  }, [grid, colCount]);

  const safeRow = Math.min(selected.row, Math.max(0, rowCount - 1));
  const safeCol = Math.min(selected.col, Math.max(0, colCount - 1));
  const activeValue = grid[safeRow]?.[safeCol] ?? '';
  const activeDisplay = displayGrid[safeRow]?.[safeCol] ?? '';

  useEscapeLayer(editing, () => {
    if (activeValue !== valueBeforeEditRef.current)
      onCellChange?.(safeRow, safeCol, valueBeforeEditRef.current);
    setEditing(false);
  });

  useEffect(() => {
    if (editing) {
      cellInputRef.current?.focus();
    }
  }, [editing, safeRow, safeCol]);

  const moveSelection = (dRow: number, dCol: number) => {
    setEditing(false);
    setSelected({
      row: Math.max(0, Math.min(Math.max(0, rowCount - 1), safeRow + dRow)),
      col: Math.max(0, Math.min(Math.max(0, colCount - 1), safeCol + dCol)),
    });
  };

  const copyActiveCell = () => {
    const text = activeDisplay || activeValue;
    if (!text) return;
    void navigator.clipboard.writeText(text).then(() => {
      setCopiedCell(true);
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => {
        copyTimerRef.current = null;
        setCopiedCell(false);
      }, 1200);
    });
  };

  const handleGridKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (editing) return;
    // Enter and Space press Add column and Add row while one of them has focus.
    if ((event.key === 'Enter' || event.key === ' ') && event.target instanceof HTMLButtonElement) {
      return;
    }
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      moveSelection(1, 0);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      moveSelection(-1, 0);
    } else if (event.key === 'ArrowRight') {
      event.preventDefault();
      moveSelection(0, 1);
    } else if (event.key === 'ArrowLeft') {
      event.preventDefault();
      moveSelection(0, -1);
    } else if (!readOnly && event.key === 'Tab') {
      if (!event.shiftKey && safeCol < colCount - 1) {
        event.preventDefault();
        moveSelection(0, 1);
      } else if (event.shiftKey && safeCol > 0) {
        event.preventDefault();
        moveSelection(0, -1);
      }
    } else if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'c') {
      const domSel = window.getSelection();
      if (!domSel || domSel.isCollapsed) {
        event.preventDefault();
        copyActiveCell();
      }
    } else if (!readOnly && (event.key === 'Enter' || event.key === 'F2')) {
      event.preventDefault();
      setEditing(true);
    } else if (!readOnly && (event.key === 'Backspace' || event.key === 'Delete')) {
      event.preventDefault();
      onCellChange?.(safeRow, safeCol, '');
    } else if (
      !readOnly &&
      event.key.length === 1 &&
      !event.metaKey &&
      !event.ctrlKey &&
      !event.altKey
    ) {
      event.preventDefault();
      onCellChange?.(safeRow, safeCol, event.key);
      setEditing(true);
    }
  };

  if (rowCount === 0) {
    return (
      <div className="flex h-full items-center justify-center p-6 text-body text-muted">
        Empty table.
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-bg">
      {/* Formula / Cell inspector bar */}
      <div className="flex h-9 shrink-0 select-none items-center gap-2 bg-surface/60 px-3">
        <div className="flex h-control-sm min-w-11 items-center justify-center rounded-md bg-elevated px-2 font-mono text-caption text-primary">
          {cellAddress(safeRow, safeCol)}
        </div>
        <span className="font-mono text-caption italic text-muted" aria-hidden="true">
          fx
        </span>
        {readOnly ? (
          <>
            <div className="min-w-0 flex-1 select-text truncate font-mono text-code text-primary">
              {activeDisplay || <span className="text-muted/60">Empty cell</span>}
            </div>
            <span className="shrink-0 text-caption tabular-nums text-muted">
              {rowCount} × {colCount}
            </span>
            <Tooltip label={copiedCell ? 'Copied cell' : 'Copy selected cell'} placement="bottom">
              <Button
                variant="ghost"
                size="sm"
                icon={copiedCell ? CircleCheckFilled : Copy}
                aria-label="Copy selected cell"
                onClick={copyActiveCell}
                className="size-control-sm px-0"
              />
            </Tooltip>
          </>
        ) : (
          <input
            type="text"
            aria-label="Formula or cell value"
            value={activeValue}
            placeholder="Value or formula (=SUM(A1:A5))"
            onChange={(event) => {
              onCellChange?.(safeRow, safeCol, event.target.value);
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault();
                moveSelection(1, 0);
              }
            }}
            className="min-w-0 flex-1 bg-transparent font-mono text-code text-primary placeholder:text-muted/60 focus:outline-none"
          />
        )}
      </div>

      {/* Interactive A1 grid */}
      <div
        className={cn(
          'scrollbar-gutter-auto min-h-0 flex-1 overflow-auto bg-bg focus:outline-none',
          bottomPadding && 'pb-20',
        )}
        tabIndex={0}
        onKeyDown={handleGridKeyDown}
      >
        <table className="w-full table-fixed" style={{ borderCollapse: 'collapse' }}>
          <colgroup>
            <col className="w-11" />
            {Array.from({ length: colCount }, (_, colIndex) => (
              <col key={colIndex} className="min-w-28 w-36" />
            ))}
            {!readOnly && onAddCol && <col className="w-10" />}
          </colgroup>
          <thead className="sticky top-0 z-10 select-none bg-surface">
            <tr className="divide-x divide-divider">
              <th className="h-control-sm bg-surface text-center text-caption font-medium text-muted" />
              {Array.from({ length: colCount }, (_, colIndex) => (
                <th
                  key={colIndex}
                  className={cn(
                    'h-control-sm px-2 text-center font-mono text-caption font-medium text-muted',
                    safeCol === colIndex && 'bg-active/60 text-primary',
                  )}
                >
                  {columnIndexToLetter(colIndex)}
                </th>
              ))}
              {!readOnly && onAddCol && (
                <th className="h-control-sm bg-surface p-0 text-center">
                  <Tooltip label="Add column" placement="bottom">
                    <button
                      type="button"
                      aria-label="Add column"
                      onClick={onAddCol}
                      className="flex size-full cursor-pointer items-center justify-center text-muted hover:bg-elevated hover:text-primary"
                    >
                      <Plus className="size-icon-xs" />
                    </button>
                  </Tooltip>
                </th>
              )}
            </tr>
          </thead>
          <tbody className="divide-y divide-divider">
            {grid.map((row, rowIndex) => (
              <tr key={rowIndex} className="divide-x divide-divider">
                <td
                  className={cn(
                    'sticky left-0 z-0 h-control-md select-none bg-surface px-2 text-right font-mono text-caption tabular-nums text-muted',
                    safeRow === rowIndex && 'bg-active/60 text-primary',
                  )}
                >
                  {rowIndex + 1}
                </td>
                {Array.from({ length: colCount }, (_, colIndex) => {
                  const raw = row[colIndex] ?? '';
                  const key = `${String(rowIndex)}:${String(colIndex)}`;
                  const fmt = formats[key] ?? {};
                  const isSelected = safeRow === rowIndex && safeCol === colIndex;
                  const isEditingCell = isSelected && editing;
                  const display = displayGrid[rowIndex]?.[colIndex] ?? '';
                  const isNumeric = display !== '' && !Number.isNaN(Number(display));
                  const alignClass =
                    fmt.align === 'center'
                      ? 'text-center'
                      : fmt.align === 'right' || (!fmt.align && isNumeric && rowIndex > 0)
                        ? 'text-right'
                        : 'text-left';

                  return (
                    <td
                      key={colIndex}
                      style={
                        isSelected ? { boxShadow: 'inset 0 0 0 1.5px var(--accent)' } : undefined
                      }
                      onClick={() => {
                        if (!isSelected) {
                          setSelected({ row: rowIndex, col: colIndex });
                          setEditing(false);
                        }
                      }}
                      onDoubleClick={() => {
                        if (readOnly) return;
                        setSelected({ row: rowIndex, col: colIndex });
                        setEditing(true);
                      }}
                      className={cn(
                        'h-control-md cursor-cell select-text px-2.5 text-body text-primary transition-colors',
                        rowIndex === 0 && 'bg-elevated/40 text-body-strong',
                        isSelected && 'bg-active/60',
                        fmt.bold && 'font-semibold',
                        fmt.italic && 'italic',
                        isNumeric && 'tabular-nums',
                        alignClass,
                      )}
                    >
                      {isEditingCell ? (
                        <input
                          ref={cellInputRef}
                          type="text"
                          value={raw}
                          onFocus={() => {
                            valueBeforeEditRef.current = raw;
                          }}
                          onChange={(event) => {
                            onCellChange?.(rowIndex, colIndex, event.target.value);
                          }}
                          onBlur={() => {
                            setEditing(false);
                          }}
                          onKeyDown={(event) => {
                            if (event.key === 'Enter') {
                              event.preventDefault();
                              moveSelection(1, 0);
                            } else if (event.key === 'Tab') {
                              if (!event.shiftKey && colIndex < colCount - 1) {
                                event.preventDefault();
                                moveSelection(0, 1);
                              } else if (event.shiftKey && colIndex > 0) {
                                event.preventDefault();
                                moveSelection(0, -1);
                              } else {
                                setEditing(false);
                              }
                            }
                          }}
                          className="size-full bg-transparent text-body text-primary focus:outline-none"
                        />
                      ) : (
                        <span className="block truncate">{display}</span>
                      )}
                    </td>
                  );
                })}
                {!readOnly && onAddCol && <td className="bg-bg" />}
              </tr>
            ))}
            {!readOnly && onAddRow && (
              <tr>
                <td colSpan={colCount + 2} className="bg-bg px-3 py-2 text-left">
                  <Tooltip label="Append a new row" placement="right">
                    <Button variant="ghost" size="sm" icon={Plus} onClick={onAddRow}>
                      Add row
                    </Button>
                  </Tooltip>
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
