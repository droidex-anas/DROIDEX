import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { inSubmenuCorridor } from './submenuCorridor';

describe('inSubmenuCorridor', () => {
  const rightPanel = { left: 260, right: 580, top: 100, bottom: 420 };
  const originRight = { x: 180, y: 160 };

  it('keeps diagonal movement toward a right-side panel inside the corridor', () => {
    assert.equal(inSubmenuCorridor({ x: 210, y: 240 }, originRight, rightPanel), true);
    assert.equal(inSubmenuCorridor({ x: 245, y: 360 }, originRight, rightPanel), true);
    assert.equal(inSubmenuCorridor({ x: 240, y: 120 }, originRight, rightPanel), true);
  });

  it('drops straight vertical movement or movement away from the panel', () => {
    assert.equal(inSubmenuCorridor({ x: 180, y: 240 }, originRight, rightPanel), false);
    assert.equal(inSubmenuCorridor({ x: 160, y: 200 }, originRight, rightPanel), false);
    assert.equal(inSubmenuCorridor({ x: 190, y: 40 }, originRight, rightPanel), false);
  });

  it('mirrors for a panel that flipped to the left', () => {
    const leftPanel = { left: 40, right: 360, top: 100, bottom: 420 };
    const originLeft = { x: 440, y: 160 };

    assert.equal(inSubmenuCorridor({ x: 410, y: 240 }, originLeft, leftPanel), true);
    assert.equal(inSubmenuCorridor({ x: 375, y: 360 }, originLeft, leftPanel), true);
    assert.equal(inSubmenuCorridor({ x: 440, y: 240 }, originLeft, leftPanel), false);
    assert.equal(inSubmenuCorridor({ x: 460, y: 200 }, originLeft, leftPanel), false);
  });
});
