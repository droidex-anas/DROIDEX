import { expect, test, type Locator, type Page } from '@playwright/test';
import { sessionSummary } from '../../src/test/sessionSummary';
import { textEvent } from '../../src/test/textEvent';
import type { ClientCommand, ServerEvent } from '@droidex/protocol';
import { pasteAttachment } from './pasteAttachment';

const appUrl = process.env.DROIDEX_TEST_URL || '/';

// The draft is a CodeMirror editor: its content element is the textbox the
// user types into.
function composerOf(page: Page): Locator {
  return page.getByRole('textbox', { name: 'Prompt' });
}

async function startComposerTurn(page: Page) {
  const submissions: ClientCommand[] = [];
  let finishFirstTurn: (() => void) | undefined;
  await page.routeWebSocket(
    (url) => url.searchParams.has('bridgeProtocol'),
    (socket) => {
      socket.onMessage((message) => {
        if (typeof message !== 'string') return;
        const command = JSON.parse(message) as ClientCommand;
        if (command.type === 'session.send') submissions.push(command);
        if (command.type !== 'session.create') return;
        submissions.push(command);
        const event: ServerEvent = {
          type: 'session.created',
          clientRef: command.clientRef,
          session: sessionSummary('composer-test-chat', {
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
  return { composer, submissions, finishFirstTurn };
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
