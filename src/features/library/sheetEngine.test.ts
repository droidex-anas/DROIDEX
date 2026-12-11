import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  cellAddress,
  columnIndexToLetter,
  evaluateCellDisplay,
  parseCellAddress,
  parseCsvToGrid,
  serializeGridToCsv,
} from './sheetEngine.ts';

describe('sheetEngine', () => {
  it('converts column indices and A1 cell references round-trip', () => {
    assert.equal(columnIndexToLetter(0), 'A');
    assert.equal(columnIndexToLetter(25), 'Z');
    assert.equal(columnIndexToLetter(26), 'AA');
    assert.equal(cellAddress(0, 0), 'A1');
    assert.deepEqual(parseCellAddress('AA12'), { row: 11, col: 26 });
    assert.equal(parseCellAddress('invalid'), null);
  });

  it('round-trips quoted CSV values and trims trailing empty grid cells', () => {
    const csv = 'Item,Price,Notes\n"Widget, Pro",42,"Says ""hi"""\nGadget,18,Clean';
    const grid = parseCsvToGrid(csv, 10, 6);
    assert.equal(grid.length, 10);
    assert.equal(grid[0].length, 6);
    assert.equal(grid[1][0], 'Widget, Pro');
    assert.equal(grid[1][2], 'Says "hi"');
    assert.equal(serializeGridToCsv(grid), csv);
  });

  it('evaluates SUM, AVG, COUNT, MIN, MAX, arithmetic, and detects reference cycles', () => {
    const grid = parseCsvToGrid(
      'Item,Value\nA,10\nB,20\nC,30\nTotal,=SUM(B2:B4)\nAverage,=AVG(B2:B4)\nCount,=COUNT(B2:B4)\nMin,=MIN(B2:B4)\nMax,=MAX(B2:B4)\nTax,=B5*0.1\nCycleA,=B12\nCycleB,=B11',
      14,
      3,
    );
    assert.equal(evaluateCellDisplay(grid, 4, 1), '60');
    assert.equal(evaluateCellDisplay(grid, 5, 1), '20');
    assert.equal(evaluateCellDisplay(grid, 6, 1), '3');
    assert.equal(evaluateCellDisplay(grid, 7, 1), '10');
    assert.equal(evaluateCellDisplay(grid, 8, 1), '30');
    assert.equal(evaluateCellDisplay(grid, 9, 1), '6');
    assert.equal(evaluateCellDisplay(grid, 10, 1), '#CYCLE');
  });
});
