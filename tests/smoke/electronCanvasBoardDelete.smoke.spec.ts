// Deleting frames on the board against the harness: the keys that delete, the
// toast's Undo and ⌘Z, where the keyboard goes, a refused Undo, and where the
// toast stands on the board.

import { expect, test, type Page } from '@playwright/test';
import { box, frame, openBoard, serveBoard } from './board/boardPage';

serveBoard();

const removeCalls = (page: Page) => page.evaluate(() => window.boardHarness.removeCalls);
const undoCalls = (page: Page) => page.evaluate(() => window.boardHarness.undoCalls);

test('Delete removes the selection once, moves to its neighbour, and Undo brings it back', async ({
  page,
}) => {
  await openBoard(page);
  await page.evaluate(() => window.boardHarness.select(['a']));
  await frame(page, 'A').locator('[data-frame-header]').focus();

  // A second press while the first is on its way sends nothing more.
  await page.keyboard.press('Delete');
  await page.keyboard.press('Backspace');
  expect(await removeCalls(page)).toEqual([{ mutationId: expect.any(String), designIds: ['a'] }]);

  await page.evaluate(() => window.boardHarness.answerRemove(0));
  await expect(frame(page, 'A')).toHaveCount(0);
  const toast = page.getByRole('status').filter({ hasText: 'Deleted Design A' });
  await expect(toast).toBeVisible();
  await expect(frame(page, 'B').locator('[data-frame-header]')).toBeFocused();
  expect(await page.evaluate(() => window.boardHarness.interaction().selectedFrameIds)).toEqual([
    'b',
  ]);
  await expect(page.getByTestId('canvas-board').locator('p[role="status"]')).toHaveText(
    'Design A deleted',
  );

  await toast.getByRole('button', { name: 'Undo' }).click();
  expect(await undoCalls(page)).toEqual([{ mutationId: expect.any(String), undoId: 'undo_0' }]);
  await page.evaluate(() => window.boardHarness.answerUndo(0));
  await expect(frame(page, 'A')).toBeVisible();
  await page.clock.runFor(500);
  await expect(toast).toHaveCount(0);
});

test('⌘Z undoes the latest deletion once, and an occupied place is said plainly', async ({
  page,
}) => {
  await openBoard(page);
  const board = page.getByTestId('canvas-board');
  await page.evaluate(() => window.boardHarness.select(['b']));
  await board.focus();
  await page.keyboard.press('Backspace');
  await page.evaluate(() => window.boardHarness.answerRemove(0));
  await expect(frame(page, 'B')).toHaveCount(0);
  // The last frame in reading order hands the keyboard back to the one before it.
  await expect(frame(page, 'A').locator('[data-frame-header]')).toBeFocused();

  await page.keyboard.press('ControlOrMeta+z');
  await page.evaluate(() => window.boardHarness.answerUndo(0));
  await expect(frame(page, 'B')).toBeVisible();

  await page.evaluate(() => window.boardHarness.select(['b']));
  await board.focus();
  await page.keyboard.press('Delete');
  await page.evaluate(() => window.boardHarness.answerRemove(1));
  await page.keyboard.press('ControlOrMeta+z');
  // Undo is not retried: a second ⌘Z has nothing left to take.
  await page.keyboard.press('ControlOrMeta+z');
  expect((await undoCalls(page)).map((call) => call.undoId)).toEqual(['undo_0', 'undo_1']);
  await page.evaluate(() => window.boardHarness.refuseUndo(1));
  await expect(page.getByText('Something now sits where Design B was.')).toBeVisible();
  await expect(frame(page, 'B')).toHaveCount(0);
});

test('the undo toast keeps to the corner Edit’s panel leaves, above the bottom bars where they would meet', async ({
  page,
}) => {
  await openBoard(page);
  await page.evaluate(() => window.boardHarness.select(['a']));
  await page.getByTestId('canvas-board').focus();
  await page.keyboard.press('Delete');
  await page.evaluate(() => window.boardHarness.answerRemove(0));
  const toast = page.getByRole('status').filter({ hasText: 'Deleted Design A' });
  await expect(toast).toBeVisible();
  // Where the toast stands once its rise in, or its glide to a new place, is over.
  const settled = async () => {
    await page.clock.runFor(1000);
    return box(toast);
  };

  // Wide enough for the toast beside the toolbar centred on the board, and
  // beside the element panel floating over the board's right edge.
  await page.keyboard.press('e');
  await page.evaluate(() => window.boardHarness.resize(1800));
  const board = await box(page.getByTestId('canvas-board'));
  const panel = await box(page.getByRole('region', { name: 'Element styles' }));
  const placed = await settled();
  expect(Math.round(placed.x + placed.width)).toBe(Math.round(panel.x - 16));
  expect(Math.round(placed.y + placed.height)).toBe(Math.round(board.y + board.height - 16));
  const remaining = await box(frame(page, 'B'));
  expect(placed.y).toBeGreaterThan(remaining.y + remaining.height);

  // An armed tool's options over the toolbar lift it as well.
  await page.evaluate(() => window.boardHarness.resize(900));
  await page.getByTestId('canvas-board').focus();
  await page.keyboard.press('r');
  const options = await box(page.locator('.canvas-tool-options'));
  const lifted = await settled();
  expect(Math.round(lifted.y + lifted.height)).toBe(Math.round(options.y - 8));
  await page.keyboard.press('Escape');

  // Too narrow to sit beside the zoom bar and the toolbar, the toast stands above both.
  await page.evaluate(() => window.boardHarness.resize(600));
  const zoom = await box(page.getByRole('group', { name: 'Zoom' }));
  const toolbar = await box(page.locator('.canvas-toolbar'));
  const narrow = await settled();
  expect(Math.round(narrow.y + narrow.height)).toBe(Math.round(Math.min(zoom.y, toolbar.y) - 8));
});
