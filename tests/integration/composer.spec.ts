import { expect, test, type Locator, type Page } from '@playwright/test';
import { sessionSummary } from '../../src/test/sessionSummary';
import { textEvent } from '../../src/test/textEvent';
import type { ClientCommand, ServerEvent } from '@droidex/protocol';
import { pasteAttachment } from './pasteAttachment';

const appUrl = process.env.DROIDEX_TEST_URL || '/';

// The draft is a CodeMirror editor: its content element is the textbox the
// user types into, and chips on the first line show up as left padding on it.
function composerOf(page: Page): Locator {
  return page.getByRole('textbox', { name: 'Prompt' });
}

function indentOf(composer: Locator): () => Promise<number> {
  return () => composer.evaluate((el) => Number.parseFloat(getComputedStyle(el).paddingLeft));
}

const BASE_PADDING_PX = 16;

test('the plus button offers plugins and Visualize joins the prompt as a selection', async ({
  page,
}) => {
  await page.goto(appUrl);
  const composer = composerOf(page);
  await expect(composer).toBeVisible();

  await page.getByRole('button', { name: 'Add files or a plugin' }).click();
  const menu = page.getByRole('dialog', { name: 'Add to this prompt' });
  await expect(menu.getByText('Files', { exact: true })).toBeVisible();
  await menu.getByText('Visualize', { exact: true }).click();

  const removeChip = page.getByRole('button', { name: 'Remove Visualize' });
  await expect(removeChip).toBeVisible();
  await expect(menu).toHaveCount(0);
  // The plugin rides along as a selection: the draft stays the user's own words.
  await expect(composer).toHaveText('');
  // The selection is the command, so it can be sent on its own.
  await expect(page.getByRole('button', { name: 'Send prompt' })).toBeEnabled();

  // It sits on the draft's own first line, so that line starts after it and
  // typing continues from there.
  // The indent lands in a layout effect after the selection commits, so poll it.
  const indent = indentOf(composer);
  await expect.poll(indent).toBeGreaterThan(BASE_PADDING_PX + 40);
  await composer.click();
  await composer.pressSequentially('a chart of the last week');
  await expect(composer).toHaveText('a chart of the last week');
  await expect(removeChip).toBeVisible();

  // The row that added it takes it back off, and the line reclaims the space.
  await page.getByRole('button', { name: 'Add files or a plugin' }).click();
  await menu.getByRole('option', { name: /Visualize/, checked: true }).click();
  await expect(removeChip).toHaveCount(0);
  await expect.poll(indent).toBe(BASE_PADDING_PX);

  // Added after words, it joins the sentence there, and the same row takes it out.
  await page.getByRole('button', { name: 'Add files or a plugin' }).click();
  await menu.getByText('Visualize', { exact: true }).click();
  await expect(composer.locator('[data-skill="visualize"]')).toBeVisible();
  await expect(removeChip).toHaveCount(0);
  await page.getByRole('button', { name: 'Add files or a plugin' }).click();
  await menu.getByRole('option', { name: /Visualize/, checked: true }).click();
  await expect(composer).toHaveText('a chart of the last week');

  // One Backspace at the start of an empty draft takes the whole selection off.
  await composer.fill('');
  await page.getByRole('button', { name: 'Add files or a plugin' }).click();
  await menu.getByText('Visualize', { exact: true }).click();
  await expect(removeChip).toBeVisible();
  await composer.click();
  await composer.press('Backspace');
  await expect(removeChip).toHaveCount(0);
});

test('the slash menu keeps /visualize out of the draft text', async ({ page }) => {
  await page.goto(appUrl);
  const composer = composerOf(page);

  await composer.fill('/visual');
  await page.getByText('visualize', { exact: true }).click();

  await expect(page.getByRole('button', { name: 'Remove Visualize' })).toBeVisible();
  await expect(composer).toHaveText('');
});

test('the slash menu stays visible and clickable in a short bottom split', async ({ page }) => {
  await page.setViewportSize({ width: 1000, height: 600 });
  await page.addInitScript(() => {
    localStorage.setItem('droid-theme', JSON.stringify({ uiFontSize: 18 }));
  });
  await startComposerTurn(page);

  const mod = await page.evaluate(() =>
    navigator.userAgent.includes('Mac OS X') ? 'Meta' : 'Control',
  );
  await page.keyboard.press(`${mod}+Shift+D`);
  const composers = composerOf(page);
  await expect(composers).toHaveCount(2);

  const bottomComposer = composers.last();
  await bottomComposer.click();
  await bottomComposer.fill('/visual');

  const item = page.getByText('visualize', { exact: true });
  await expect(item).toBeVisible();
  const box = (await item.boundingBox())!;
  expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.y + box.height).toBeLessThanOrEqual(600);
  expect(box.height).toBeGreaterThanOrEqual(20);

  await item.click();
  await expect(page.getByRole('button', { name: 'Remove Visualize' })).toBeVisible();
  await expect(bottomComposer).toHaveText('');
});

// A selection wider than half the line would leave no room to type, so it stops
// indenting and takes a row of its own instead of pushing the draft off-screen.
test('a selection too wide for the first line moves above it', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(appUrl);
  const composer = composerOf(page);
  await expect(composer).toBeVisible();
  const indent = indentOf(composer);

  await page.getByRole('button', { name: 'Add files or a plugin' }).click();
  await page
    .getByRole('dialog', { name: 'Add to this prompt' })
    .getByText('Visualize', { exact: true })
    .click();
  await expect.poll(indent).toBeGreaterThan(BASE_PADDING_PX + 40);

  // Phone widths give the composer the full window, so the column only narrows
  // on the desktop layout: widen the sidebar as far as it goes and shrink the
  // window to the narrowest desktop width, squeezing the composer's line until
  // the selection no longer fits on it.
  const handle = page.getByRole('separator', { name: 'Resize sidebar' });
  const grip = await handle.boundingBox();
  if (!grip) throw new Error('The resize handle has no box.');
  const y = grip.y + grip.height / 2;
  await page.mouse.move(grip.x + grip.width / 2, y);
  await page.mouse.down();
  await page.mouse.move(grip.x + grip.width / 2 + 400, y, { steps: 8 });
  await page.mouse.up();
  await page.setViewportSize({ width: 640, height: 900 });
  await expect.poll(indent).toBe(BASE_PADDING_PX);
  // Still staged, still visible, and still removable.
  await expect(page.getByRole('button', { name: 'Remove Visualize' })).toBeVisible();
  await expect(composer).toBeVisible();
});

test('the plus menu is reachable by keyboard and on a narrow window', async ({ page }) => {
  await page.setViewportSize({ width: 420, height: 900 });
  await page.goto(appUrl);

  const trigger = page.getByRole('button', { name: 'Add files or a plugin' });
  await trigger.click();
  const menu = page.getByRole('dialog', { name: 'Add to this prompt' });
  const box = (await menu.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(420);

  // Opening puts focus in the search on the first row; the arrows walk the rows.
  await expect(menu.getByRole('combobox')).toBeFocused();
  const highlighted = menu.locator('[role="option"][aria-selected="true"]');
  await expect(highlighted).toContainText('Files');
  await page.keyboard.press('ArrowDown');
  await expect(highlighted).toContainText('Library');
  await page.keyboard.press('ArrowDown');
  await expect(highlighted).toContainText('Visualize');
  await page.keyboard.press('ArrowUp');
  await expect(highlighted).toContainText('Library');
  await page.keyboard.press('ArrowUp');
  await expect(highlighted).toContainText('Files');

  // Escape closes it and hands focus back to the draft.
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
  await expect(composerOf(page)).toBeFocused();
});

test('the autonomy menu opens on the current level and picks one by its number', async ({
  page,
}) => {
  await page.goto(appUrl);
  const pill = page.getByRole('button', { name: /^Autonomy:/ });
  await pill.click();

  const levels = page.getByRole('menu', { name: 'Autonomy' }).getByRole('menuitemradio');
  await expect(levels).toHaveCount(4);
  const checked = page.getByRole('menuitemradio', { checked: true });
  await expect(checked).toHaveCount(1);
  await expect(checked).toBeFocused();

  await page.keyboard.press('4');
  await expect(levels).toHaveCount(0);
  await expect(pill).toHaveAccessibleName('Autonomy: Full access');

  // Only the chosen level says what it means on this harness.
  await pill.click();
  await expect(page.getByText("Droid's safety checks can still ask.")).toHaveCount(1);
  await expect(page.getByRole('menuitemradio', { checked: true })).toContainText('Full access');
});

// Replacing a multi-line draft with a longer single-line one (what recalling a
// prompt with ArrowUp does) adds characters while removing line breaks, so the
// editor has to shrink even though the draft grew.
test('the composer shrinks when a longer draft needs fewer lines', async ({ page }) => {
  await page.setViewportSize({ width: 700, height: 900 });
  await page.goto(appUrl);
  const composer = composerOf(page);
  const editor = page.locator('.cm-editor').first();
  const height = () => editor.evaluate((el) => el.getBoundingClientRect().height);

  await composer.click();
  await composer.pressSequentially('first');
  const oneLine = await height();
  for (const line of ['second', 'third']) {
    await composer.press('Shift+Enter');
    await composer.pressSequentially(line);
  }
  await expect.poll(height).toBeGreaterThan(oneLine);

  // Longer than the three lines it replaces, but only one line tall.
  await composer.press('ControlOrMeta+a');
  await composer.pressSequentially('one line again');
  await expect(composer).toHaveText('one line again');
  await expect.poll(height).toBe(oneLine);
});

test('the draft renders markdown as it is typed', async ({ page }) => {
  await page.goto(appUrl);
  const composer = composerOf(page);

  await composer.click();
  await composer.pressSequentially('## Plan');
  await composer.press('Shift+Enter');
  await composer.pressSequentially('ship **now**');

  // The heading marker folds once the caret leaves the line; the bold marks
  // fold too, while the text underneath stays exactly what was typed.
  await expect(composer).toHaveText('Planship now');
});

async function startComposerTurn(page: Page, provider: 'droid' | 'claude' = 'droid') {
  const submissions: ClientCommand[] = [];
  const commands: ClientCommand[] = [];
  let finishFirstTurn: (() => void) | undefined;
  await page.routeWebSocket(
    (url) => url.searchParams.has('bridgeProtocol'),
    (socket) => {
      socket.onMessage((message) => {
        if (typeof message !== 'string') return;
        const command = JSON.parse(message) as ClientCommand;
        commands.push(command);
        if (command.type === 'session.send') submissions.push(command);
        if (command.type !== 'session.create') return;
        submissions.push(command);
        const event: ServerEvent = {
          type: 'session.created',
          clientRef: command.clientRef,
          session: sessionSummary('composer-test-chat', {
            provider,
            goal: command.goal,
            title: command.title,
            phase: 'running',
            streaming: true,
          }),
        };
        let seq = 0;
        const emit = (event: ServerEvent) => {
          seq += 1;
          socket.send(
            JSON.stringify({
              type: 'events.batch',
              generation: 'composer-test',
              firstSeq: seq,
              lastSeq: seq,
              events: [{ seq, event }],
            }),
          );
        };
        finishFirstTurn = () => {
          emit({ type: 'session.updated', session: { ...event.session, streaming: false } });
        };
        emit(event);
      });
    },
  );
  await page.goto(appUrl);
  const composer = composerOf(page);

  await composer.fill('ship **now**');
  await composer.press('Enter');
  await expect
    .poll(() => submissions)
    .toMatchObject([{ type: 'session.create', goal: 'ship **now**' }]);
  await expect(composer).not.toContainText('ship now');
  await expect(page.getByRole('button', { name: 'Stop turn' })).toBeVisible();
  if (!finishFirstTurn) throw new Error('The test chat did not start a turn');
  return { composer, submissions, commands, finishFirstTurn };
}

test('composer drafts stay with their chats across switching and reload', async ({ page }) => {
  const sessions = [
    sessionSummary('draft-chat-a', { title: 'Draft chat A', cwd: '/repo' }),
    sessionSummary('draft-chat-b', { title: 'Draft chat B', cwd: '/repo' }),
  ];
  let send: (event: ServerEvent) => void = () => undefined;
  let withdrawal: ClientCommand | undefined;
  await page.addInitScript(() => {
    window.localStorage.setItem('droid-workspaces', JSON.stringify(['/repo']));
  });
  await page.routeWebSocket(
    (url) => url.searchParams.has('bridgeProtocol'),
    (socket) => {
      let sequence = 0;
      const emit = (send = (event: ServerEvent) => {
        sequence += 1;
        socket.send(
          JSON.stringify({
            type: 'events.batch',
            generation: 'composer-draft-test',
            firstSeq: sequence,
            lastSeq: sequence,
            events: [{ seq: sequence, event }],
          }),
        );
      });
      socket.onMessage((message) => {
        if (typeof message !== 'string') return;
        const command = JSON.parse(message) as ClientCommand;
        if (command.type === 'connect') emit({ type: 'connection', status: 'connected' });
        if (command.type === 'sessions.list') {
          emit({ type: 'sessions.list', sessions });
        }
        if (command.type === 'session.withdrawSteer') withdrawal = command;
      });
    },
  );
  await page.goto(appUrl);

  const rowA = page.locator('[data-testid="session-row"][data-app-session-id="draft-chat-a"]');
  const rowB = page.locator('[data-testid="session-row"][data-app-session-id="draft-chat-b"]');
  const composer = composerOf(page);
  const visualizeChip = page.getByRole('button', { name: 'Remove Visualize' });
  await expect(rowA).toBeVisible();
  await expect(rowB).toBeVisible();

  await rowA.click();
  // Picked first, Visualize leads the draft; the words follow it.
  await page.getByRole('button', { name: 'Add files or a plugin' }).click();
  await page
    .getByRole('dialog', { name: 'Add to this prompt' })
    .getByText('Visualize', { exact: true })
    .click();
  await composer.fill('alpha draft');

  await rowB.click();
  await expect(composer).not.toContainText('alpha draft');
  await expect(visualizeChip).toHaveCount(0);
  await composer.fill('beta draft');

  await rowA.click();
  await expect(composer).toHaveText('alpha draft');
  await expect(visualizeChip).toBeVisible();

  await page.reload();
  await expect(rowA).toBeVisible();
  await rowA.click();
  await expect(composer).toHaveText('alpha draft');
  await expect(visualizeChip).toBeVisible();

  await rowB.click();
  await expect(composer).toHaveText('beta draft');
  await expect(visualizeChip).toHaveCount(0);

  // A steer taken back in B while A shows an old prompt joins B's draft, and
  // neither draft replaces the other.
  for (const appSessionId of ['draft-chat-a', 'draft-chat-b']) {
    send({
      type: 'event.appended',
      event: textEvent(`${appSessionId}-prompt`, {
        appSessionId,
        sourceSessionId: 'user',
        author: 'user',
        text: 'already sent',
      }),
    });
  }
  send({
    type: 'session.updated',
    session: {
      ...sessions[1],
      phase: 'running',
      streaming: true,
      pendingSteers: [{ id: 'steer-b', text: 'beta steer', sentAt: 1, canWithdraw: true }],
    },
  });
  await page.getByText('beta steer').hover();
  await page.getByRole('button', { name: 'Take back to edit' }).click();
  await rowA.click();
  await expect(composer).toHaveText('alpha draft');
  await expect(page.getByTestId('chat-view')).toContainText('already sent');
  await composer.press('ControlOrMeta+Home');
  await composer.press('ArrowUp');
  await expect(composer).toHaveText('already sent');
  if (withdrawal?.type !== 'session.withdrawSteer') throw new Error('The steer was not withdrawn');
  send({
    type: 'session.steerWithdrawn',
    appSessionId: 'draft-chat-b',
    steerId: 'steer-b',
    requestId: withdrawal.requestId,
    withdrawn: true,
    text: 'beta steer',
  });
  await rowB.click();
  await expect(composer).toHaveText(/^beta draft\s*beta steer$/);
  await composer.press('ControlOrMeta+End');
  await composer.pressSequentially('!');
  await rowA.click();
  await composer.press('ArrowDown');
  await expect(composer).toHaveText('alpha draft');
});

test('/spec, /fast and /side stay app-owned and target the current chat', async ({ page }) => {
  const { composer, commands, finishFirstTurn } = await startComposerTurn(page, 'claude');
  finishFirstTurn();
  await expect(page.getByRole('button', { name: 'Stop turn' })).not.toBeVisible();

  await composer.fill('/');
  await expect(page.getByText('spec', { exact: true })).toBeVisible();
  await expect(page.getByRole('button').filter({ hasText: 'compact' })).toHaveCount(0);

  await composer.fill('/spec');
  await page.getByText('spec', { exact: true }).click();
  await expect(page.getByText('Spec mode', { exact: true })).toBeVisible();
  await expect
    .poll(() => commands)
    .toContainEqual({
      type: 'session.updateSettings',
      appSessionId: 'composer-test-chat',
      interactionMode: 'spec',
    });
  await composer.fill('/spec');
  await page.getByText('spec', { exact: true }).click();
  await expect(page.getByText('Spec mode', { exact: true })).not.toBeVisible();
  await expect
    .poll(() => commands)
    .toContainEqual({
      type: 'session.updateSettings',
      appSessionId: 'composer-test-chat',
      interactionMode: 'auto',
    });

  for (const [command, fastMode] of [
    ['/fast', true],
    ['/fast off', false],
    ['/fast on', true],
  ] as const) {
    await composer.fill(command);
    if (command === '/fast') {
      await page.getByRole('button', { name: 'Send prompt', exact: true }).click();
    } else {
      await composer.press('Enter');
    }
    await expect(composer).not.toContainText(command);
    await expect
      .poll(() => commands.filter((entry) => entry.type === 'session.updateSettings').at(-1))
      .toMatchObject({ appSessionId: 'composer-test-chat', fastMode });
  }

  await composer.fill('/side Why this approach?');
  await composer.press('Enter');
  await expect(composer).not.toContainText('/side');
  await expect
    .poll(() => commands.filter((entry) => entry.type === 'session.fork'))
    .toMatchObject([
      {
        appSessionId: 'composer-test-chat',
        lineage: 'side',
        prompt: 'Why this approach?',
      },
    ]);
  await composer.fill('/side Another question');
  await composer.press('Enter');
  await expect(
    page.getByText('The side chat is still starting. Ask again when it opens.'),
  ).toBeVisible();
  await expect(composer).toHaveText('/side Another question');
  expect(commands.filter((entry) => entry.type === 'session.fork')).toHaveLength(1);
  expect(commands.filter((entry) => entry.type === 'session.send')).toHaveLength(0);
});

test('the first prompt opens a chat and a queued follow-up waits for its turn', async ({
  page,
}) => {
  const { composer, submissions, finishFirstTurn } = await startComposerTurn(page);
  await composer.fill('Keep going');
  await composer.press('ControlOrMeta+Enter');
  const queue = page.getByText('Queued · sends after the current turn');
  await expect(queue).toBeVisible();
  await expect(composer).not.toContainText('Keep going');
  expect(submissions).toHaveLength(1);

  finishFirstTurn();
  await expect
    .poll(() => submissions.at(1))
    .toEqual({
      type: 'session.send',
      appSessionId: 'composer-test-chat',
      text: 'Keep going',
      typed: true,
    });
  await expect(queue).not.toBeVisible();
});

test('a queued follow-up sends when its attachment finishes after the current turn', async ({
  page,
}) => {
  const { composer, submissions, finishFirstTurn } = await startComposerTurn(page);
  const savedAttachment = Promise.withResolvers<string>();
  await pasteAttachment(page, () => savedAttachment.promise);

  await composer.fill('Read my notes');
  await composer.press('ControlOrMeta+Enter');
  const working = page.getByTestId('chat-view').getByText('Working', { exact: true });
  await expect(working).toBeVisible();
  finishFirstTurn();
  await expect(working).toHaveCount(0);
  expect(submissions).toHaveLength(1);

  savedAttachment.resolve('/tmp/notes.txt');
  await expect(composer).not.toContainText('Read my notes');
  await expect
    .poll(() => submissions.slice(1))
    .toEqual([
      {
        type: 'session.send',
        appSessionId: 'composer-test-chat',
        text: 'Read my notes\n\n@/tmp/notes.txt',
      },
    ]);
  await expect(page.getByText('Queued · sends after the current turn')).not.toBeVisible();
});

test('a long paste becomes a chip that can be edited, queued, taken back and sent whole', async ({
  page,
}) => {
  const { composer, submissions, finishFirstTurn } = await startComposerTurn(page);
  const lines = Array.from({ length: 120 }, (_, index) => `line ${String(index + 1)}`);
  await composer.evaluate((editor, text) => {
    const clipboardData = new DataTransfer();
    clipboardData.setData('text/plain', text);
    editor.dispatchEvent(
      new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData }),
    );
  }, lines.join('\n'));

  const chip = page.getByRole('button', { name: 'Open pasted text: line 1' });
  await expect(chip).toContainText('Pasted · 120 lines');
  await expect(composer).not.toContainText('line 1');

  await chip.click();
  const pasted = page.getByRole('textbox', { name: 'Pasted text' });
  await expect(pasted).toHaveValue(lines.join('\n'));
  await pasted.fill(['edited first line', ...lines.slice(1)].join('\n'));
  await page.keyboard.press('Escape');
  await expect(pasted).toHaveCount(0);

  const editedChip = page.getByRole('button', { name: 'Open pasted text: edited first line' });
  await expect(editedChip).toBeVisible();
  await composer.fill('Explain this log');
  await composer.press('ControlOrMeta+Enter');

  const waiting = page.getByText('Pasted · 120 lines');
  await expect(editedChip).toHaveCount(0);
  await expect(waiting).toBeVisible();
  await waiting.hover();
  await page.getByRole('button', { name: 'Edit in composer' }).click();
  await expect(editedChip).toBeVisible();
  await expect(composer).toHaveText('Explain this log');

  await composer.press('ControlOrMeta+Enter');
  await expect(editedChip).toHaveCount(0);
  finishFirstTurn();
  await expect
    .poll(() => submissions.at(1))
    .toEqual({
      type: 'session.send',
      appSessionId: 'composer-test-chat',
      text: [
        'Explain this log',
        '',
        '<pasted-content>',
        'edited first line',
        ...lines.slice(1),
        '</pasted-content>',
      ].join('\n'),
    });
  // The sent message shows the same card, never the block it travelled in.
  await expect(editedChip).toBeVisible();
  await expect(page.getByTestId('chat-view')).not.toContainText('pasted-content');
});
