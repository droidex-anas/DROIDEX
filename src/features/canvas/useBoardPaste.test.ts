import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { dismissToast, subscribeToasts, type ToastItem } from '../../lib/toast';
import type { CanvasFrame, CreateFramesInput, FigmaBox, OwnedAsset } from '@droidex/protocol';
import { placeFigmaFrame, placePastedSvg, type PasteBoard } from './useBoardPaste';

let shown: ToastItem[] = [];
const stopWatching = subscribeToasts((toasts) => {
  shown = toasts;
});
afterEach(() => {
  for (const item of shown) dismissToast(item.id);
});
process.on('exit', stopWatching);

const FIGMA =
  '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg"><path d="M0 0h24v24H0z" fill="#0D99FF"/></svg>';

const asset: OwnedAsset = {
  assetId: 'ast_logo',
  mime: 'image/svg+xml',
  width: 24,
  height: 24,
  bytes: 160,
  sha256: 'a'.repeat(64),
};

const logoFrame: CanvasFrame = {
  designId: 'dsg_logo',
  name: 'Logo mark',
  rect: { x: 0, y: 0, width: 24, height: 24 },
  layoutVersion: 1,
  manifestVersion: 1,
  revisionId: null,
  designSystem: { id: 'droidex', version: 1, mode: 'light' },
  variantOf: null,
  seededRevisionId: null,
  hidden: false,
  build: { status: 'pending', generation: 1 },
};

const FIGMA_LINK = 'https://www.figma.com/design/AbC123/Shop?node-id=1-2';

const figmaRoot: FigmaBox = {
  kind: 'box',
  name: 'Checkout',
  x: 0,
  y: 0,
  width: 390,
  height: 844,
  absolute: false,
  sizing: null,
  constraints: null,
  opacity: 1,
  layout: null,
  fills: [],
  stroke: null,
  radius: [0, 0, 0, 0],
  shadows: [],
  clips: true,
  children: [],
};
function fakeBoard() {
  let current = true;
  const created: CreateFramesInput[] = [];
  const focused: string[] = [];
  const board: PasteBoard = {
    canvasId: 'cv',
    isCurrent: () => current,
    beside: undefined,
    designSystem: { id: 'droidex', version: 1, mode: 'light' },
    importSvg: async () => asset,
    importFigma: async () => ({
      link: FIGMA_LINK,
      root: figmaRoot,
      fonts: [],
      missingFonts: [],
    }),
    createFrames: async (input) => {
      created.push(input);
      return { canvasId: 'cv', frames: [logoFrame] };
    },
    focusFrame: (designId) => focused.push(designId),
  };
  return { board, created, focused, leave: () => (current = false) };
}

test('a paste begun before the board left its canvas creates nothing and says nothing', async () => {
  const { board, created, focused, leave } = fakeBoard();
  board.importSvg = async () => {
    leave();
    return asset;
  };
  await placePastedSvg({ name: 'Logo mark', markup: async () => FIGMA }, board);
  assert.deepEqual(created, []);
  assert.deepEqual(focused, []);

  const failing = fakeBoard();
  failing.board.importSvg = async () => {
    failing.leave();
    throw new Error('The SVG could not be read.');
  };
  await placePastedSvg({ name: 'Logo mark', markup: async () => FIGMA }, failing.board);
  assert.deepEqual(shown, []);
});

test('a Figma read that lands after the board left its canvas creates nothing', async () => {
  const left = fakeBoard();
  left.board.importFigma = async () => {
    left.leave();
    return { link: FIGMA_LINK, root: figmaRoot, fonts: [], missingFonts: [] };
  };
  assert.equal(await placeFigmaFrame(FIGMA_LINK, left.board), null);
  assert.deepEqual(left.created, []);
});
