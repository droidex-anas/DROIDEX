import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { evaluateCellDisplay, parseCsvToGrid, serializeGridToCsv } from './sheetEngine.ts';

describe('sheetEngine', () => {
  it('round-trips quoted CSV values and evaluates formulas with cycle detection', () => {
    const csv =
      'Item,Value,Notes\n"Widget, Pro",10,"Says ""hi"""\nB,20,Clean\nC,30,\nTotal,=SUM(B2:B4),\nAvg,=AVG(B2:B4),\nCount,=COUNT(B2:B4),\nMin,=MIN(B2:B4),\nMax,=MAX(B2:B4),\nTax,=B5*0.1,\nCycleA,=B12,\nCycleB,=B11,';
    const grid = parseCsvToGrid(csv, 14, 4);
    assert.equal(grid[1][0], 'Widget, Pro');
    assert.equal(grid[1][2], 'Says "hi"');
    assert.equal(serializeGridToCsv(grid), csv);
    assert.equal(evaluateCellDisplay(grid, 4, 1), '60');
    assert.equal(evaluateCellDisplay(grid, 5, 1), '20');
    assert.equal(evaluateCellDisplay(grid, 6, 1), '3');
    assert.equal(evaluateCellDisplay(grid, 7, 1), '10');
    assert.equal(evaluateCellDisplay(grid, 8, 1), '30');
    assert.equal(evaluateCellDisplay(grid, 9, 1), '6');
    assert.equal(evaluateCellDisplay(grid, 10, 1), '#CYCLE');
  });

  it('preserves TSV tab delimiters even when row 1 contains commas', () => {
    const tsv = 'Smith, Alice\t42\tNotes, Inc.\nWidget, Pro\t10\t"Contains\ttab"\nPlain\t20\tClean';
    const grid = parseCsvToGrid(tsv, 6, 4, '\t');
    assert.equal(grid[0][0], 'Smith, Alice');
    assert.equal(grid[0][1], '42');
    assert.equal(grid[0][2], 'Notes, Inc.');
    assert.equal(grid[1][0], 'Widget, Pro');
    assert.equal(grid[1][2], 'Contains\ttab');
    grid[0][1] = '99';
    assert.equal(
      serializeGridToCsv(grid, '\t'),
      'Smith, Alice\t99\tNotes, Inc.\nWidget, Pro\t10\t"Contains\ttab"\nPlain\t20\tClean',
    );
  });
});
