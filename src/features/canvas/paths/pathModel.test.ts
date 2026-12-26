import assert from 'node:assert/strict';
import test from 'node:test';
import { readPathData, type PathSegment } from './pathData';
import { movedData, moveGrip, pathGrips, type Point } from './pathModel';

function segments(d: string) {
  const read = readPathData(d, 'source');
  assert.ok(read, d);
  return read;
}

function lastAnchor(read: PathSegment[]) {
  const grip = pathGrips(read).findLast(({ kind }) => kind === 'anchor');
  assert.ok(grip);
  return grip;
}

/** The path's last anchor moved by `delta`, then by `back`; the data that writes. */
function movedLast(d: string, delta: Point, back: Point): string | null {
  const read = segments(d);
  const there = moveGrip(read, lastAnchor(read), delta);
  assert.ok(there);
  const again = moveGrip(there, lastAnchor(there), back);
  assert.ok(again);
  return movedData(read, again);
}

/** The data the path writes with its `index`th grip, in path order, moved by `delta`. */
function moved(d: string, index: number, delta: Point): string {
  const read = segments(d);
  const after = moveGrip(read, pathGrips(read)[index], delta);
  assert.ok(after);
  const written = movedData(read, after);
  assert.ok(written && readPathData(written, 'board'), `board path data: ${String(written)}`);
  return written;
}

test('a moved path is written spaced for an edit, its numbers as written; one moved back writes nothing', () => {
  for (const [source, written] of [
    ['M10,20 L30 40 Z', 'M10 20 L31 41 Z'],
    ['m1 2 3 4 5 6', 'm1 2 3 4 6 7'],
    ['M0 0\n  C1 2,3 4,5 6\tS.5.5 1e2 -1', 'M0 0 C1 2 3 4 5 6 S1.5 1.5 101 0'],
    ['M0 0a1 1 0 0110 10', 'M0 0 a1 1 0 0 1 11 11'],
    ['M1-2 .5.5', 'M1 -2 1.5 1.5'],
  ]) {
    assert.equal(movedLast(source, { x: 1, y: 1 }, { x: 0, y: 0 }), written);
    // There and back is no move, so the source stays byte for byte.
    assert.equal(movedLast(source, { x: 3.333, y: -7 }, { x: -3.333, y: 7 }), null, source);
  }
});

test('a moved grip rewrites only the numbers it moves, at two decimals, and keeps every other point drawn', () => {
  assert.equal(moved('M0 0 L10 10 L20 0', 1, { x: 1.234, y: -2 }), 'M0 0 L11.23 8 L20 0');
  // A relative segment after the anchor is written again so its end stays put.
  assert.equal(moved('m0 0 l10 10 l10 -10', 1, { x: 5, y: 0 }), 'm0 0 l15 10 l5 -10');
  // An anchor carries the cubic handles on either side of it; a handle moves alone.
  const curve = 'M0 0 C0 10 10 10 10 0 C10 -10 20 -10 20 0';
  assert.equal(moved(curve, 3, { x: 1, y: 1 }), 'M0 0 C0 10 11 11 11 1 C11 -9 20 -10 20 0');
  assert.equal(moved(curve, 1, { x: 2, y: 0 }), 'M0 0 C2 10 10 10 10 0 C10 -10 20 -10 20 0');
  // A curve after a close starts from its subpath's first point, and follows it.
  assert.equal(
    moved('M0 0 L10 0 Z C5 5 8 8 10 10', 0, { x: 1, y: 1 }),
    'M1 1 L10 0 Z C6 6 8 8 10 10',
  );
  assert.equal(moved('M0 0 A5 5 0 0 1 10 0', 1, { x: 0, y: 2 }), 'M0 0 A5 5 0 0 1 10 2');
  assert.equal(moved('M0 0 L1 1', 1, { x: -1.001, y: 0 }), 'M0 0 L0 1');
});
