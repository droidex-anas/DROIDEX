import assert from 'node:assert/strict';
import test from 'node:test';
import type { Tile } from './tileGrid';
import { assignPanes, type PaneSlot } from './tileLayout';

function tile(id: string, appSessionId = id): Tile {
  return { id, page: { kind: 'chat', appSessionId } };
}

function slots(panes: PaneSlot[]): Record<string, number> {
  return Object.fromEntries(panes.map((pane) => [pane.tileId, pane.slot]));
}

test('panes follow their tiles, so moving, splitting or closing one leaves the others mounted', () => {
  // The unsplit page becomes a grid tile showing the same chat, in the same pane.
  const unsplit = assignPanes([], [tile('page', 'a')]);
  const split = assignPanes(unsplit, [tile('t1', 'a'), tile('t2', 'b')]);
  assert.deepEqual(slots(split), { t1: 0, t2: 1 });

  const swapped = assignPanes(split, [tile('t2', 'b'), tile('t1', 'a')]);
  assert.deepEqual(slots(swapped), { t1: 0, t2: 1 });

  const closed = assignPanes(swapped, [tile('t2', 'b')]);
  const added = assignPanes(closed, [tile('t2', 'b'), tile('t3', 'c')]);
  assert.deepEqual(slots(added), { t2: 1, t3: 0 });
});
