import { expect, test, type Page } from '@playwright/test';
import type { FrameRect } from '@droidex/protocol';
import { box, boardUrl, frame, openBoard, serveBoard, stubGuests } from './board/boardPage';

serveBoard();

test('window blur and focus leaving the board cancel without arranging and release capture', async ({
  page,
}) => {
  for (const loss of ['window', 'outside']) {
    await openBoard(page);
    const board = page.getByTestId('canvas-board');
    await board.focus();
    const acknowledged = await box(frame(page, 'A'));
    await drag(page, 'A', 60, 40, false);
    expect((await box(frame(page, 'A'))).x).toBeGreaterThan(acknowledged.x);
    expect(await board.evaluate((root) => root.hasPointerCapture(1))).toBe(true);
    if (loss === 'window') await page.evaluate(() => window.dispatchEvent(new Event('blur')));
    else await page.locator('#outside').focus();
    await page.mouse.up();
    await page.clock.runFor(32);
    expect(await page.evaluate(() => window.boardHarness.calls)).toEqual([]);
    const restored = await box(frame(page, 'A'));
    expect(restored.x).toBeCloseTo(acknowledged.x, 1);
    expect(restored.y).toBeCloseTo(acknowledged.y, 1);
    expect(await board.evaluate((root) => root.hasPointerCapture(1))).toBe(false);
    await drag(page, 'A');
    await expect.poll(() => page.evaluate(() => window.boardHarness.calls.length)).toBe(1);
  }
});

/** A board with more frames than there are live preview slots. */
async function openCrowdedBoard(page: Page, frames: number) {
  await page.setViewportSize({ width: 1300, height: 1100 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.clock.install({ time: new Date('2026-10-07T12:00:00Z') });
  await page.clock.pauseAt(new Date('2026-10-07T12:01:00Z'));
  await page.goto(boardUrl(`font=14&frames=${String(frames)}`));
  await expect(page.getByTestId('canvas-board')).toBeVisible();
  await expect(page.locator('[data-harness-preview]').first()).toBeVisible();
  await page.clock.runFor(32);
}

function mountedPreviews(page: Page) {
  return page
    .locator('[data-harness-preview]')
    .evaluateAll((nodes) =>
      nodes.map((node) => (node instanceof HTMLElement ? node.dataset.harnessPreview : null)),
    );
}

async function drag(page: Page, name: string, x = 60, y = 40, release = true) {
  const header = await box(frame(page, name).locator(':scope > div').first());
  const origin = { x: Math.round(header.x + 30), y: Math.round(header.y + 8) };
  await page.mouse.move(origin.x, origin.y);
  await page.clock.runFor(32);
  await page.mouse.down();
  await page.mouse.move(origin.x + x, origin.y + y);
  await page.clock.runFor(32);
  if (release) await page.mouse.up();
}

async function wheel(
  page: Page,
  x: number,
  y: number,
  deltaY: number,
  options: WheelEventInit = { ctrlKey: true },
) {
  const prevented = await page.getByTestId('canvas-board').evaluate(
    (root, point) => {
      return !root.dispatchEvent(
        new WheelEvent('wheel', {
          clientX: point.x,
          clientY: point.y,
          deltaY: point.deltaY,
          ...point.options,
          bubbles: true,
          cancelable: true,
        }),
      );
    },
    { x, y, deltaY, options },
  );
  expect(prevented).toBe(true);
  await page.clock.runFor(32);
}

async function renderedRect(page: Page, name: string): Promise<FrameRect> {
  return frame(page, name).evaluate((element) => {
    if (!(element instanceof HTMLElement)) throw new Error('Missing frame');
    return {
      x: parseFloat(element.style.left),
      y: parseFloat(element.style.top),
      width: parseFloat(element.style.width),
      height: 300,
    };
  });
}

async function transform(page: Page) {
  return page
    .getByTestId('canvas-board')
    .locator(':scope > div')
    .first()
    .evaluate((root) => {
      if (!(root instanceof HTMLElement)) throw new Error('Missing world layer');
      return root.style.transform;
    });
}

test('two deferred releases retain separate holds until each frame receives newer layout', async ({
  page,
}) => {
  await openBoard(page);
  await drag(page, 'A');
  const heldA = await renderedRect(page, 'A');
  await drag(page, 'B', -40, 30);
  const heldB = await renderedRect(page, 'B');
  expect(await renderedRect(page, 'A')).toEqual(heldA);
  expect(await page.evaluate(() => window.boardHarness.calls.length)).toBe(2);
  await page.evaluate(() => {
    window.boardHarness.resolve(0);
    window.boardHarness.publish('b', { x: 700, y: 340, width: 400, height: 300 }, 3);
  });
  await page.clock.runFor(32);
  expect(await renderedRect(page, 'A')).toEqual(heldA);
  expect(await renderedRect(page, 'B')).toEqual(heldB);
  await page.evaluate(() =>
    window.boardHarness.publish('a', { x: 170, y: 95, width: 400, height: 300 }, 4),
  );
  await page.clock.runFor(32);
  await expect
    .poll(() => renderedRect(page, 'A'))
    .toEqual({ x: 170, y: 95, width: 400, height: 300 });
  expect(await renderedRect(page, 'B')).toEqual(heldB);
  await page.evaluate(() =>
    window.boardHarness.publish('b', { x: 610, y: 330, width: 400, height: 300 }, 4),
  );
  await page.clock.runFor(32);
  await expect
    .poll(() => renderedRect(page, 'B'))
    .toEqual({ x: 610, y: 330, width: 400, height: 300 });
});

test('Escape during a re-drag withdraws a move still waiting on an unanswered one', async ({
  page,
}) => {
  await openBoard(page);
  const acknowledged = await renderedRect(page, 'A');
  await drag(page, 'A');
  await expect.poll(() => renderedRect(page, 'A')).not.toEqual(acknowledged);
  const sent = await renderedRect(page, 'A');
  await drag(page, 'A', 30, 20);
  await drag(page, 'A', 25, 20, false);
  await page.keyboard.press('Escape');
  await page.mouse.up();
  await page.evaluate(() => window.boardHarness.answer(0));
  await page.clock.runFor(32);
  await expect.poll(() => renderedRect(page, 'A')).toEqual(sent);
  expect(await page.evaluate(() => window.boardHarness.calls.length)).toBe(1);
});

test('obsolete arrange rejections cannot replace newer work or report stale errors', async ({
  page,
}) => {
  await openBoard(page);
  await drag(page, 'A');
  await drag(page, 'A', 30, 20);
  const newest = await renderedRect(page, 'A');
  await page.evaluate(() => window.boardHarness.reject(0));
  await page.clock.runFor(32);
  expect(await renderedRect(page, 'A')).toEqual(newest);
  await expect(page.getByRole('alert')).toHaveCount(0);
  await page.evaluate(() => {
    window.boardHarness.publish('a', { x: 200, y: 120, width: 400, height: 300 }, 4);
  });
  await page.clock.runFor(32);
  await expect
    .poll(() => renderedRect(page, 'A'))
    .toEqual({ x: 200, y: 120, width: 400, height: 300 });
  await page.evaluate(() => window.boardHarness.reject(1));
  await page.clock.runFor(32);
  await expect(page.getByRole('alert')).toHaveCount(0);
  expect(await renderedRect(page, 'A')).toEqual({ x: 200, y: 120, width: 400, height: 300 });
  await drag(page, 'B');
  await page.evaluate(() => window.boardHarness.reject(2));
  await page.clock.runFor(32);
  await expect(page.getByRole('alert')).toHaveText('Arrange rejected');
  expect(await renderedRect(page, 'B')).toEqual({ x: 650, y: 300, width: 400, height: 300 });
});

test('keyboard nudges write one at a time, each at the layout version the last one left', async ({
  page,
}) => {
  await openBoard(page);
  const board = page.getByTestId('canvas-board');

  // With a selection the arrows stop panning and nudge it instead: one world
  // unit, ten with Shift. A nudge on one still saving waits for it to land and
  // is written at the layout version that one leaves.
  await page.evaluate(() => window.boardHarness.select(['a']));
  await expect(page.locator('#outside')).toHaveAttribute('aria-pressed', 'true');
  await board.focus();
  const selectedView = await transform(page);
  await page.keyboard.press('ArrowRight');
  await expect.poll(() => page.evaluate(() => window.boardHarness.calls.length)).toBe(1);
  await page.keyboard.press('Shift+ArrowRight');
  await page.clock.runFor(32);
  expect(await page.evaluate(() => window.boardHarness.calls.length)).toBe(1);
  await page.evaluate(() => window.boardHarness.answer(0));
  await expect.poll(() => page.evaluate(() => window.boardHarness.calls.length)).toBe(2);
  const nudged = await page.evaluate(() => window.boardHarness.calls.map((call) => call.frames));
  expect(nudged).toEqual([
    [{ designId: 'a', expectedLayoutVersion: 3, rect: { x: 101, y: 50, width: 400, height: 300 } }],
    [{ designId: 'a', expectedLayoutVersion: 4, rect: { x: 111, y: 50, width: 400, height: 300 } }],
  ]);
  expect(await transform(page)).toBe(selectedView);

  // A descendant control keeps its own arrows, and they neither pan nor nudge.
  await page.getByRole('button', { name: 'Fit', exact: true }).focus();
  await page.keyboard.press('ArrowDown');
  await page.clock.runFor(32);
  expect(await transform(page)).toBe(selectedView);
  expect(await page.evaluate(() => window.boardHarness.calls.length)).toBe(2);
});

test('at most four previews stay mounted and the interacted frame keeps its slot', async ({
  page,
}) => {
  await openCrowdedBoard(page, 6);
  const live = await mountedPreviews(page);
  expect(live).toHaveLength(4);

  // Interact drives one frame, so it holds a slot wherever the board is looking.
  const board = page.getByTestId('canvas-board');
  await page.evaluate(() => window.boardHarness.select(['a']));
  await board.focus();
  await page.keyboard.press('Enter');
  await expect(board).toHaveAttribute('data-board-mode', 'interact');

  // Pan the interacted frame clear off the top of the board, leaving plenty of
  // other visible frames to compete for the four slots.
  await wheel(page, 400, 300, 400, { deltaX: 0 });
  await page.clock.runFor(200);
  const boardBox = await box(board);
  const frameA = await box(frame(page, 'A'));
  expect(frameA.y + frameA.height).toBeLessThanOrEqual(boardBox.y);

  const panned = await mountedPreviews(page);
  expect(panned).toHaveLength(4);
  expect(panned).toContain('a');
});

test('a live guest keeps its element through selection, zoom, arrange, a resized pane and the source drawer', async ({
  page,
}) => {
  await stubGuests(page);
  await openBoard(page);
  await page.goto(boardUrl('preview=guest'));
  await page.evaluate(() => {
    window.boardGuestReady = true;
  });
  await page.clock.runFor(240);
  await expect(page.locator('[data-preview-phase="ready"]')).toHaveCount(2);
  const held = () =>
    page.evaluate(() => {
      const kept = Reflect.get(window, '__heldGuests') as Element[] | undefined;
      const guests = [...document.querySelectorAll('webview')];
      if (!kept) Object.assign(window, { __heldGuests: guests });
      return (kept ?? guests).every((guest, index) => guest === guests[index] && guest.isConnected);
    });
  expect(await held()).toBe(true);

  const board = page.getByTestId('canvas-board');
  await page.evaluate(() => window.boardHarness.select(['b']));
  await board.focus();
  for (const key of ['-', '+', 'Shift+Digit1']) {
    await page.keyboard.press(key);
    await page.clock.runFor(240);
  }
  await page.evaluate(() =>
    window.boardHarness.publish('a', { x: 160, y: 80, width: 400, height: 300 }, 4),
  );
  await page.evaluate(() => window.boardHarness.resize(640));
  await page.clock.runFor(64);
  await page.evaluate(() => window.boardHarness.resize(1000));
  await page.clock.runFor(64);

  // The source drawer opens beside the board and, closed, hands focus back to B.
  await page.getByRole('button', { name: 'Source of Design B', exact: true }).click();
  await expect(page.locator('[data-harness-source="b"]')).toBeVisible();
  await page.clock.runFor(64);
  await page.evaluate(() => window.boardHarness.closeSource());
  await page.clock.runFor(32);
  await expect(frame(page, 'B').locator('[data-frame-header]')).toBeFocused();

  expect(await held()).toBe(true);
  await expect(page.locator('[data-preview-phase="ready"]')).toHaveCount(2);
});
