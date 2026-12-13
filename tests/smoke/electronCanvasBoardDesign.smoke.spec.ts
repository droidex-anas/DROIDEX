// The board's Design mode against the harness: hovering and picking elements
// in a stand-in guest, the outlines it draws, the quick prompt it opens, the
// frame toolbar's Variants of what it picked, and how a click on empty board
// leaves Design and Edit.

import { expect, test } from '@playwright/test';
import { box, frame, openBoard, serveBoard, stubGuests } from './board/boardPage';

serveBoard();

test('Design names what it hovers, picks by click, shift-click and text drag, and hands the quick prompt to the composer', async ({
  page,
}) => {
  await stubGuests(page);
  // The guest's design: a card holding a title, in the design's own pixels. The
  // card runs on past the frame's bottom edge, which clips it.
  await page.addInitScript(() => {
    const title = { elementId: 'el_title', instancePath: '0/0', tagName: 'h1' };
    const card = { elementId: 'el_card', instancePath: '0', tagName: 'section' };
    const titleRect = { x: 8, y: 8, width: 240, height: 30 };
    const cardRect = { x: 0, y: 0, width: 400, height: 900 };
    const at = (point: unknown) => {
      const { x, y } = point as { x: number; y: number };
      if (x > 390) return null;
      return y < 38 ? { ...title, rect: titleRect } : { ...card, rect: cardRect };
    };
    window.guestAnswer = (command, argument) => {
      if (command === 'hover') return at(argument);
      if (command !== 'probe') return null;
      if ('at' in argument) return at(argument.at);
      const text = { excerpt: 'Pro plan', rect: { x: 10, y: 12, width: 90, height: 20 } };
      return { ...title, rect: titleRect, text };
    };
  });
  await openBoard(page, 14, 'reduce', '&preview=guest&edit=1&design=1');
  await page.evaluate(() => {
    window.boardGuestReady = true;
  });
  await page.clock.runFor(240);
  await expect(page.locator('[data-preview-phase="ready"]')).toHaveCount(2);

  const board = page.getByTestId('canvas-board');
  await board.focus();
  await page.keyboard.press('d');
  await expect(board).toHaveAttribute('data-board-mode', 'design');
  await expect(page.getByRole('button', { name: 'Design', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  );

  const drawn = await box(frame(page, 'A').locator('.canvas-sheet'));
  const scale = drawn.width / 400;
  const point = (x: number, y: number) => ({ x: drawn.x + x * scale, y: drawn.y + y * scale });
  const settle = () => page.clock.runFor(64);

  // The hover names the component the element is written in, then its tag.
  const title = point(20, 20);
  await page.mouse.move(title.x, title.y);
  await settle();
  const hover = page.locator('[data-element-hover]');
  await expect(hover).toHaveAttribute('data-element-hover', 'h1');
  await expect(hover.locator('.canvas-element-tag')).toHaveText('Cardh1');

  // A click picks the element and opens the quick prompt beside it, ready to type.
  await page.mouse.click(title.x, title.y);
  await settle();
  const picks = page.locator('[data-design-pick]');
  await expect(picks).toHaveCount(1);
  expect((await box(picks)).width).toBeCloseTo(240 * scale, 0);
  const prompt = page.getByRole('textbox', { name: 'Prompt for the picked elements' });
  await expect(prompt).toBeFocused();
  await expect(prompt).toHaveAttribute('placeholder', 'Describe the change to Card');
  // A design pick leaves the frame selection alone.
  expect(await page.evaluate(() => window.boardHarness.interaction().selectedFrameIds)).toEqual([]);

  // Shift-click adds the card beside it; the prompt stays open and moves to it.
  const card = point(300, 200);
  await page.keyboard.down('Shift');
  await page.mouse.click(card.x, card.y);
  await page.keyboard.up('Shift');
  await settle();
  await expect(picks).toHaveCount(2);
  await expect(prompt).toBeVisible();
  // It goes below what the frame shows of the card, just under the frame.
  const placed = page.locator('[data-design-pick-prompt]');
  await expect(placed).toHaveAttribute('data-side', 'below');
  expect((await box(placed)).y).toBeCloseTo(drawn.y + drawn.height + 8, 0);

  // Sending hands the words to the chat's composer, which sends with every pick.
  await prompt.fill('Make it bolder');
  await prompt.press('Enter');
  expect(await page.evaluate(() => window.boardHarness.seeds)).toEqual([
    { text: 'Make it bolder', send: true },
  ]);
  await expect(prompt).toHaveCount(0);

  // A drag across text outlines the words it spans as it goes, naming no element under it.
  const from = point(12, 20);
  const to = point(100, 22);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 4 });
  await settle();
  const dragging = page.locator('[data-design-pick][data-dragging]');
  await expect(dragging).toHaveCount(1);
  expect((await box(dragging)).width).toBeCloseTo(90 * scale, 0);
  await expect(hover).toHaveCount(0);
  const probe = await page.evaluate(() => window.guestCommands.at(-1));
  expect(probe).toMatchObject({ command: 'probe', from: { x: expect.any(Number) } });

  // Released, it picks those words in place of the picks.
  await page.mouse.up();
  await settle();
  await expect(dragging).toHaveCount(0);
  await expect(picks).toHaveCount(1);
  expect((await box(picks)).width).toBeCloseTo(90 * scale, 0);

  // Closed unsent, the prompt's words go on in the composer's draft.
  await expect(prompt).toBeFocused();
  await prompt.fill('Shorter');
  await prompt.press('Escape');
  await expect(prompt).toHaveCount(0);
  expect(await page.evaluate(() => window.boardHarness.seeds.at(-1))).toEqual({
    text: 'Shorter',
    send: false,
  });
  await expect(board).toBeFocused();

  // Escape during a drag lets go of it alone: its release picks nothing.
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(point(50, 22).x, to.y, { steps: 4 });
  await settle();
  await expect(dragging).toHaveCount(1);
  await page.keyboard.press('Escape');
  await expect(dragging).toHaveCount(0);
  await page.mouse.up();
  await settle();
  await expect(picks).toHaveCount(1);
  expect((await box(picks)).width).toBeCloseTo(90 * scale, 0);
  await expect(prompt).toHaveCount(0);

  // Escape takes the picks off, then leaves Design.
  await page.keyboard.press('Escape');
  await expect(picks).toHaveCount(0);
  await expect(board).toHaveAttribute('data-board-mode', 'design');
  await page.keyboard.press('Escape');
  await expect(board).toHaveAttribute('data-board-mode', 'select');

  // A click on nothing the guest marks clears the picks.
  await page.keyboard.press('d');
  await page.mouse.click(title.x, title.y);
  await settle();
  await expect(picks).toHaveCount(1);
  const empty = point(395, 100);
  await page.mouse.click(empty.x, empty.y);
  await settle();
  await expect(picks).toHaveCount(0);
});

test('Variants of a frame with a picked element rework that element, unless the options choose the frame', async ({
  page,
}) => {
  await stubGuests(page);
  await page.addInitScript(() => {
    const title = { elementId: 'el_title', instancePath: '0/0', tagName: 'h1' };
    window.guestAnswer = (command) =>
      command === 'probe' || command === 'hover'
        ? { ...title, rect: { x: 8, y: 8, width: 240, height: 30 } }
        : null;
  });
  await openBoard(page, 14, 'reduce', '&preview=guest&edit=1&design=1');
  await page.evaluate(() => {
    window.boardGuestReady = true;
  });
  await page.clock.runFor(240);
  await page.getByTestId('canvas-board').focus();
  await page.keyboard.press('d');
  const drawn = await box(frame(page, 'A').locator('.canvas-sheet'));
  await page.mouse.click(drawn.x + 20, drawn.y + 20);
  await page.clock.runFor(64);
  await expect(page.locator('[data-design-pick]')).toHaveCount(1);

  // Back in Select with the frame selected, its toolbar offers variants of the pick.
  await page.evaluate(() => window.boardHarness.select(['a']));
  const toolbar = page.getByRole('toolbar', { name: 'Design A actions' });
  const ofPick = toolbar.getByRole('button', {
    name: 'Make 3 variants of Card in Design A · main.tsx:3',
  });
  await expect(ofPick).toBeVisible();
  await toolbar.getByRole('button', { name: 'Variant options for Design A' }).click();
  const options = page.getByRole('dialog', { name: 'Variants of Design A' });
  const of = options.getByRole('radiogroup', { name: 'Of' });
  await expect(of.getByRole('radio', { name: 'Card' })).toBeChecked();
  await expect(of.getByRole('radio', { name: 'Whole frame' })).not.toBeChecked();
  await options.getByRole('button', { name: 'Make 3 variants' }).click();
  await expect(options).toHaveCount(0);

  // The request names the element, and where every copy writes it.
  const [request] = await page.evaluate(() => window.boardHarness.elementVariantRequests);
  expect(request).toMatch(/^Make 3 variants of Card in Design A\.\n/);
  expect(request).toContain('(main.tsx line 3 of Design A’s source, the same lines in every copy)');

  // Choosing the frame makes variants of the whole of it, the pick still held.
  await page.evaluate(() => window.boardHarness.answerVariants(0));
  const chevron = toolbar.getByRole('button', { name: 'Variant options for Design A' });
  await chevron.click();
  await of.getByRole('radio', { name: 'Whole frame' }).click();
  await options.getByRole('button', { name: 'Make 3 variants' }).click();
  expect(await page.evaluate(() => window.boardHarness.variantCalls)).toHaveLength(2);
  expect(await page.evaluate(() => window.boardHarness.elementVariantRequests)).toHaveLength(1);
  await page.evaluate(() => window.boardHarness.answerVariants(1));
  await expect(ofPick).toBeEnabled();

  // Options open on the pick close when a new version of the frame lets go of it.
  await page.evaluate(() => window.boardHarness.answerHistory(0));
  await toolbar.getByRole('button', { name: /^Versions of Design A/ }).click();
  await page
    .getByRole('menu', { name: 'Versions of Design A' })
    .getByRole('menuitemradio', { name: /^v1/ })
    .click();
  await page.clock.runFor(200);
  await chevron.click();
  await expect(of).toBeVisible();
  await page.evaluate(() => window.boardHarness.answerSwitch(0));
  await expect(options).toHaveCount(0);
  await expect(chevron).toBeFocused();
  expect(await page.evaluate(() => window.boardHarness.variantCalls)).toHaveLength(2);
});

test('a click on empty board leaves Edit or Design for Select and lets go of the pick; a drag there pans and keeps both', async ({
  page,
}) => {
  await stubGuests(page);
  await page.addInitScript(() => {
    window.guestAnswer = (command) =>
      command === 'hover'
        ? null
        : {
            elementId: 'el_title',
            instancePath: '0/0',
            rect: { x: 8, y: 8, width: 240, height: 30 },
            styles: {},
          };
  });
  await openBoard(page, 14, 'reduce', '&preview=guest&edit=1&design=1');
  await page.evaluate(() => {
    window.boardGuestReady = true;
  });
  await page.clock.runFor(240);
  const board = page.getByTestId('canvas-board');
  await board.focus();
  await page.keyboard.press('e');
  const sheet = await box(frame(page, 'A').locator('.canvas-sheet'));
  await page.mouse.click(sheet.x + 30, sheet.y + 20);
  await page.clock.runFor(100);
  const panel = page.getByRole('region', { name: 'Styles of the selected h1' });
  await expect(panel).toBeVisible();

  // Below Design A and left of Design B the board is empty.
  const empty = { x: sheet.x + 20, y: sheet.y + sheet.height + 60 };
  const placed = await box(frame(page, 'A'));
  await page.mouse.move(empty.x, empty.y);
  await page.mouse.down();
  await page.mouse.move(empty.x + 40, empty.y + 10);
  await page.clock.runFor(32);
  await page.mouse.up();
  expect((await box(frame(page, 'A'))).x).toBeCloseTo(placed.x + 40, 0);
  await expect(board).toHaveAttribute('data-board-mode', 'edit');
  await expect(panel).toBeVisible();

  // A press released within 4px is a click: the view holds still, and it
  // backs out of Edit at once.
  const panned = await box(frame(page, 'A'));
  await page.mouse.down();
  await page.mouse.move(empty.x + 42, empty.y + 11);
  await page.clock.runFor(32);
  await page.mouse.up();
  expect(await box(frame(page, 'A'))).toEqual(panned);
  await expect(board).toHaveAttribute('data-board-mode', 'select');
  await expect(panel).toHaveCount(0);
  await expect(page.getByRole('region', { name: 'Element styles' })).toHaveCount(0);

  await page.keyboard.press('d');
  await expect(board).toHaveAttribute('data-board-mode', 'design');
  // Space taken mid-press makes the press the hand's, never a click.
  await page.mouse.down();
  await page.keyboard.down(' ');
  await page.mouse.up();
  await page.keyboard.up(' ');
  await expect(board).toHaveAttribute('data-board-mode', 'design');
  await page.mouse.click(empty.x + 40, empty.y + 10);
  await expect(board).toHaveAttribute('data-board-mode', 'select');
});

test('Design and Edit find the element under the pointer at any UI zoom', async ({ page }) => {
  await stubGuests(page);
  // A title over a card, split at y 38 of the design's own pixels.
  await page.addInitScript(() => {
    const title = { elementId: 'el_title', instancePath: '0/0', tagName: 'h1' };
    const card = { elementId: 'el_card', instancePath: '0', tagName: 'section' };
    window.guestAnswer = (command, argument) => {
      const { y } = (command === 'probe' ? argument.at : argument) as { y: number };
      return y < 38
        ? { ...title, rect: { x: 8, y: 8, width: 240, height: 30 }, styles: {} }
        : { ...card, rect: { x: 0, y: 0, width: 400, height: 300 }, styles: {} };
    };
  });
  await openBoard(page, 14, 'reduce', '&preview=guest&edit=1&design=1');
  await page.evaluate(() => {
    window.boardGuestReady = true;
  });
  await page.clock.runFor(240);
  const board = page.getByTestId('canvas-board');
  await board.focus();
  await page.keyboard.press('d');
  const hover = page.locator('[data-element-hover]');
  /** The last press of this kind the guest heard lands at x, y of the design's own pixels. */
  const expectPressAt = async (command: 'probe' | 'pick', x: number, y: number) => {
    const sent = await page.evaluate(
      (name) => window.guestCommands.findLast((each) => each.command === name),
      command,
    );
    const at = (command === 'probe' ? sent?.at : sent) as { x: number; y: number };
    expect(at.x).toBeCloseTo(x, 1);
    expect(at.y).toBeCloseTo(y, 1);
  };

  try {
    for (const cssZoom of [1.25, 0.8]) {
      await page.evaluate((zoom) => {
        const appRoot = document.getElementById('root');
        if (appRoot) appRoot.style.zoom = String(zoom);
      }, cssZoom);
      await page.clock.runFor(64);
      const drawn = await box(frame(page, 'A').locator('.canvas-sheet'));
      const scale = drawn.width / 400;
      const point = (x: number, y: number) => ({ x: drawn.x + x * scale, y: drawn.y + y * scale });
      // Just either side of the split, so a point off by CSS zoom lands on the other one.
      for (const [y, tag] of [
        [34, 'h1'],
        [42, 'section'],
      ] as const) {
        await page.mouse.move(point(20, y).x, point(20, y).y);
        await page.clock.runFor(64);
        await expect(hover).toHaveAttribute('data-element-hover', tag);
      }
      await page.mouse.click(point(20, 34).x, point(20, 34).y);
      await page.clock.runFor(64);
      await expectPressAt('probe', 20, 34);
    }

    // Edit picks by the same point (still under the final 0.8 CSS zoom).
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    await page.keyboard.press('e');
    await expect(board).toHaveAttribute('data-board-mode', 'edit');
    await page.clock.runFor(64);
    const drawn = await box(frame(page, 'A').locator('.canvas-sheet'));
    const scale = drawn.width / 400;
    await page.mouse.click(drawn.x + 20 * scale, drawn.y + 42 * scale);
    await page.clock.runFor(100);
    await expectPressAt('pick', 20, 42);
  } finally {
    await page.evaluate(() => {
      const appRoot = document.getElementById('root');
      if (appRoot) appRoot.style.zoom = '';
    });
  }
});
