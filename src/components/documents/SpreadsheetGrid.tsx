// Unified A1 interactive spreadsheet grid shared across Library SheetStudioView
// (editable) and right-sidebar CSV/TSV/XLSX FilePreviewPane (read-only).

import { Fragment, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { defaultRangeExtractor, useVirtualizer } from '@tanstack/react-virtual';
import { CircleCheckFilled, Copy, Plus } from '@droidex/icons';
import {
  cellAddress,
  columnIndexToLetter,
  evaluateCellDisplay,
} from '../../features/library/sheetEngine';
import { useStoreSelector } from '../../hooks/useStore';
import { uiSizePx } from '../../lib/theme';
import { Button } from '../ui/Button';
import { Tooltip } from '../ui/Tooltip';
import { useEscapeLayer } from '../ui/useEscapeLayer';
import { cn } from '../ui/cn';

interface SpreadsheetGridProps {
  grid: string[][];
  readOnly?: boolean;
  onCellChange?: (row: number, col: number, value: string) => void;
  onAddRow?: () => void;
  onAddCol?: () => void;
  bottomPadding?: boolean;
}

const VIRTUAL_OVERSCAN = 8;

export function SpreadsheetGrid({
  grid,
  readOnly = false,
  onCellChange,
  onAddRow,
  onAddCol,
  bottomPadding = false,
}: SpreadsheetGridProps) {
  const [selected, setSelected] = useState({ row: 0, col: 0 });
  const [cellOpen, setEditing] = useState(false);
  const editing = cellOpen && !readOnly;
  const [copiedCell, setCopiedCell] = useState(false);
  const gridRef = useRef<HTMLDivElement>(null);
  const headerRowRef = useRef<HTMLTableRowElement>(null);
  const cellInputRef = useRef<HTMLInputElement>(null);
  const valueBeforeEditRef = useRef('');

  const spacing = useStoreSelector((state) => state.theme.spacing);
  const rowHeight = uiSizePx('control-md', spacing);
  const headerHeight = uiSizePx('control-sm', spacing);

  // An open cell's input goes away with the focus, and the next keys belong to the grid.
  const closeCell = () => {
    setEditing(false);
    gridRef.current?.focus({ preventScroll: true });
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

  const virtualizer = useVirtualizer({
    count: rowCount,
    getScrollElement: () => gridRef.current,
    estimateSize: () => rowHeight,
    overscan: VIRTUAL_OVERSCAN,
    scrollMargin: headerHeight,
    scrollPaddingStart: headerHeight,
    scrollPaddingEnd: 4,
    // Paint visible rows on the first frame, before the scroller is measured.
    initialRect: { width: 0, height: rowHeight * 24 },
    // Keep the editing row mounted even if the user scrolls it out of the viewport,
    // so the active input retains its text and focus.
    rangeExtractor: (range) => {
      const indexes = defaultRangeExtractor(range);
      if (!editing || safeRow < 0 || safeRow >= rowCount || indexes.includes(safeRow)) {
        return indexes;
      }
      return [...indexes, safeRow].sort((a, b) => a - b);
    },
  });

  const prevSizesRef = useRef({ rowHeight, headerHeight });
  useEffect(() => {
    if (
      prevSizesRef.current.rowHeight !== rowHeight ||
      prevSizesRef.current.headerHeight !== headerHeight
    ) {
      prevSizesRef.current = { rowHeight, headerHeight };
      virtualizer.measure();
    }
  }, [rowHeight, headerHeight, virtualizer]);

  useEscapeLayer(editing, () => {
    if (activeValue !== valueBeforeEditRef.current)
      onCellChange?.(safeRow, safeCol, valueBeforeEditRef.current);
    closeCell();
  });

  useEffect(() => {
    if (editing) {
      cellInputRef.current?.focus();
    }
  }, [editing, safeRow, safeCol]);

  const scrollCellIntoView = (row: number, col: number) => {
    virtualizer.scrollToIndex(row, { align: 'auto' });

    const scroller = gridRef.current;
    const headerRow = headerRowRef.current;
    if (!scroller || !headerRow) return;
    const cornerTh = headerRow.children[0];
    const colTh = headerRow.children[col + 1];
    if (!(cornerTh instanceof HTMLElement) || !(colTh instanceof HTMLElement)) return;

    const stickyWidth = cornerTh.offsetWidth;
    const cellLeft = colTh.offsetLeft;
    const cellRight = cellLeft + colTh.offsetWidth;
    const visibleLeft = scroller.scrollLeft + stickyWidth;
    const visibleRight = scroller.scrollLeft + scroller.clientWidth;

    if (cellLeft < visibleLeft) {
      scroller.scrollLeft = Math.max(0, cellLeft - stickyWidth);
    } else if (cellRight > visibleRight) {
      scroller.scrollLeft = cellRight - scroller.clientWidth;
    }
  };

  const moveSelection = (dRow: number, dCol: number) => {
    closeCell();
    const nextRow = Math.max(0, Math.min(Math.max(0, rowCount - 1), safeRow + dRow));
    const nextCol = Math.max(0, Math.min(Math.max(0, colCount - 1), safeCol + dCol));
    setSelected({ row: nextRow, col: nextCol });
    scrollCellIntoView(nextRow, nextCol);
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

  const hasAddCol = !readOnly && Boolean(onAddCol);
  const hasAddRow = !readOnly && Boolean(onAddRow);
  const totalCols = colCount + 1 + (hasAddCol ? 1 : 0);
  const ariaRowCount = rowCount + 1 + (hasAddRow ? 1 : 0);
  const virtualItems = virtualizer.getVirtualItems();
  const topSpacerHeight = virtualItems.length > 0 ? virtualItems[0].index * rowHeight : 0;
  const bottomSpacerHeight =
    virtualItems.length > 0
      ? Math.max(0, rowCount - 1 - virtualItems[virtualItems.length - 1].index) * rowHeight
      : 0;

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
        ref={gridRef}
        className={cn(
          'scrollbar-gutter-auto min-h-0 flex-1 overflow-auto bg-bg focus:outline-none',
          bottomPadding && 'pb-20',
        )}
        tabIndex={0}
        onKeyDown={handleGridKeyDown}
      >
        <table
          aria-rowcount={ariaRowCount}
          className="w-full table-fixed"
          style={{ borderCollapse: 'collapse' }}
        >
          <colgroup>
            <col className="w-11" />
            {Array.from({ length: colCount }, (_, colIndex) => (
              <col key={colIndex} className="min-w-28 w-36" />
            ))}
            {hasAddCol && <col className="w-10" />}
          </colgroup>
          <thead className="sticky top-0 z-10 select-none bg-surface">
            <tr ref={headerRowRef} aria-rowindex={1} className="divide-x divide-divider">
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
              {hasAddCol && (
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
            {topSpacerHeight > 0 && (
              <tr key="spacer-top" aria-hidden="true">
                <td
                  colSpan={totalCols}
                  className="border-0 p-0"
                  style={{ height: topSpacerHeight }}
                />
              </tr>
            )}
            {virtualItems.map((virtualRow, listIndex) => {
              const rowIndex = virtualRow.index;
              const row = grid[rowIndex];
              const prevRowIndex = listIndex > 0 ? virtualItems[listIndex - 1].index : rowIndex - 1;
              const gapRows = rowIndex - prevRowIndex - 1;

              return (
                <Fragment key={rowIndex}>
                  {gapRows > 0 && (
                    <tr aria-hidden="true">
                      <td
                        colSpan={totalCols}
                        className="border-0 p-0"
                        style={{ height: gapRows * rowHeight }}
                      />
                    </tr>
                  )}
                  <tr aria-rowindex={rowIndex + 2} className="divide-x divide-divider">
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
                      const isSelected = safeRow === rowIndex && safeCol === colIndex;
                      const isEditingCell = isSelected && editing;
                      const display = displayGrid[rowIndex]?.[colIndex] ?? '';
                      const isNumeric = display !== '' && !Number.isNaN(Number(display));

                      return (
                        <td
                          key={colIndex}
                          style={
                            isSelected
                              ? { boxShadow: 'inset 0 0 0 1.5px var(--accent)' }
                              : undefined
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
                            isNumeric && 'tabular-nums',
                            isNumeric && rowIndex > 0 ? 'text-right' : 'text-left',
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
                    {hasAddCol && <td className="bg-bg" />}
                  </tr>
                </Fragment>
              );
            })}
            {bottomSpacerHeight > 0 && (
              <tr key="spacer-bottom" aria-hidden="true">
                <td
                  colSpan={totalCols}
                  className="border-0 p-0"
                  style={{ height: bottomSpacerHeight }}
                />
              </tr>
            )}
            {hasAddRow && (
              <tr aria-rowindex={rowCount + 2}>
                <td colSpan={totalCols} className="bg-bg px-3 py-2 text-left">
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
