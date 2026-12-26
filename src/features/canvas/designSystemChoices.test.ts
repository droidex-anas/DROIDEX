import assert from 'node:assert/strict';
import test from 'node:test';
import {
  chooseDesignSystem,
  AUTO_DESIGN_SYSTEM,
  designSystemChoice,
  followLatest,
  forgetDesignSystem,
  NEW_CANVAS_KEY,
  oweCreatedCanvasChoice,
  settleCreatedCanvasChoice,
  type DesignSystemChoice,
} from './designSystemChoices';
import { canvasContextOf, type FramePin } from './framePins';
import type { DesignSystemSummary } from '@droidex/protocol';

const stored = new Map<string, string>();
Object.defineProperty(globalThis, 'localStorage', {
  configurable: true,
  value: {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => stored.set(key, value),
  },
});

const ocean: DesignSystemChoice = {
  ref: { id: 'kit_ocean', version: 3, mode: 'dark' },
  name: 'Ocean',
};
const linen: DesignSystemChoice = {
  ref: { id: 'kit_linen', version: 1, mode: 'light' },
  name: 'Linen',
};

function onCanvas(key: string) {
  return { designSystem: designSystemChoice(key)?.ref ?? null, imageAssetIds: [] };
}

test('the canvas a Design home send makes keeps the kit that send was pinned to', () => {
  chooseDesignSystem(NEW_CANVAS_KEY, ocean);
  oweCreatedCanvasChoice('ref-1');
  // The user moves the home on before the canvas exists.
  chooseDesignSystem(NEW_CANVAS_KEY, linen);

  settleCreatedCanvasChoice('ref-1', 'cv_made');
  assert.deepEqual(designSystemChoice('cv_made'), ocean);
  // Settling is once: a replayed bootstrap does not overwrite a later choice.
  chooseDesignSystem('cv_made', linen);
  settleCreatedCanvasChoice('ref-1', 'cv_made');
  assert.deepEqual(designSystemChoice('cv_made'), linen);

  chooseDesignSystem(NEW_CANVAS_KEY, null);
  oweCreatedCanvasChoice('ref-2');
  settleCreatedCanvasChoice('ref-2', 'cv_plain');
  assert.equal(designSystemChoice('cv_plain'), null);
});

test('choices follow their kit’s latest version and never move back to an older one', () => {
  chooseDesignSystem('cv_a', ocean);
  chooseDesignSystem('cv_b', linen);

  const swatch = { surface: '#fff', accent: '#000' };
  const listed = (version: number, name: string): DesignSystemSummary => ({
    id: ocean.ref.id,
    version,
    name,
    kind: 'user',
    swatches: { light: swatch, dark: swatch },
    cover: false,
    savedAt: null,
    proposal: false,
  });
  followLatest([listed(4, 'Deep ocean')]);
  assert.deepEqual(designSystemChoice('cv_a'), {
    ref: { id: 'kit_ocean', version: 4, mode: 'dark' },
    name: 'Deep ocean',
  });
  assert.deepEqual(designSystemChoice('cv_b'), linen);
  // A list read before that save answers late; the choice stays on the newer version.
  followLatest([listed(3, 'Ocean')]);
  assert.equal(designSystemChoice('cv_a')?.ref.version, 4);
});

test('deleting a kit returns the canvases that chose it to Auto, and Undo gives them back', () => {
  chooseDesignSystem('cv_e', linen);
  chooseDesignSystem('cv_f', linen);
  const deleted = forgetDesignSystem('kit_linen');
  assert.deepEqual(designSystemChoice('cv_f'), AUTO_DESIGN_SYSTEM);
  // A frame made with the deleted kit does not bring it back.
  const pin: FramePin = {
    canvasId: 'cv_e',
    designId: 'd1',
    revisionId: 'r1',
    name: 'Pricing',
    size: '720 × 520',
    designSystem: linen.ref,
  };
  assert.deepEqual(canvasContextOf([pin], onCanvas('cv_e'))?.designSystem, AUTO_DESIGN_SYSTEM.ref);

  // A canvas the user moved on meanwhile keeps its new choice.
  chooseDesignSystem('cv_f', ocean);
  deleted.restore();
  assert.deepEqual(designSystemChoice('cv_e'), linen);
  assert.deepEqual(designSystemChoice('cv_f'), ocean);
});
