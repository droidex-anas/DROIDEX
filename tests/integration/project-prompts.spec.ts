import { expect, test } from '@playwright/test';
import { session } from '../fixtures/automationFixtures';
import { PROJECT, openProject, gateWaiting } from './projectsFixture';

test("a worker's long request reads in full in the chat and is answered once the worker takes it", async ({
  page,
}) => {
  const bridge = await openProject(page);
  await page.getByRole('button', { name: 'Hide tasks' }).click();
  const detail = `npm test -- --runInBand\n${'--reporter=dot '.repeat(40)}`;
  const diff = '--- a/src/parse.ts\n+++ b/src/parse.ts\n@@ -1 +1 @@\n-old\n+new';
  for (const [requestId, shown, changes] of [
    ['run-1', detail, diff],
    ['run-2', '', diff],
    ['run-3', '', ''],
  ])
    bridge.emit({
      type: 'approval.requested',
      request: {
        appSessionId: 'worker-2',
        requestId,
        kind: 'apply_patch',
        title: 'Apply a patch',
        detail: shown,
        diff: changes,
        canAlwaysAllow: false,
        raw: null,
      },
    });
  const prompt = page.getByTestId('project-prompt');
  await expect(prompt).toContainText('Parser step 2 needs a permission');
  await expect(prompt.getByLabel('Request')).toHaveText(detail.trim());
  await expect(prompt.getByLabel('Changes')).toContainText('old');
  await expect(prompt.getByLabel('Changes')).toContainText('new');
  await expect(prompt.getByRole('button', { name: /Always allow/ })).toHaveCount(0);
  // Not taken until the worker settles it: the card stays, busy, and nothing reads as answered.
  await prompt.getByRole('button', { name: 'Allow once' }).click();
  await expect
    .poll(() => bridge.responses)
    .toEqual([{ requestId: 'run-1', outcome: 'proceed_once' }]);
  await expect(prompt.getByRole('group')).toHaveAttribute('aria-busy', 'true');
  await expect(prompt.getByRole('button', { name: /Deny/ })).toHaveAttribute(
    'aria-disabled',
    'true',
  );
  // A request that went stale comes off the screen unanswered.
  bridge.emit({ type: 'interaction.cancelled', appSessionId: 'worker-2', requestId: 'run-1' });
  // The worker's next request, with no details of its own, can still be answered.
  await expect(prompt.getByLabel('Request')).toHaveCount(0);
  await expect(prompt.getByLabel('Changes')).toContainText('new');
  await prompt.getByRole('button', { name: /Deny/ }).click();
  await expect.poll(() => bridge.responses).toHaveLength(2);
  expect(bridge.responses[1]).toEqual({ requestId: 'run-2', outcome: 'refuse' });
  bridge.emit({
    type: 'interaction.cancelled',
    appSessionId: 'worker-2',
    requestId: 'run-2',
    answeredByUser: true,
  });
  // One that says nothing of what it would do can only be denied.
  await expect(prompt).toContainText("The worker didn't say what this would do");
  await expect(prompt.getByLabel('Changes')).toHaveCount(0);
  await expect(prompt.getByRole('button', { name: 'Allow once' })).toHaveCount(0);
  await expect(prompt.getByRole('button', { name: /Deny/ })).toBeVisible();
  bridge.emit({ type: 'interaction.cancelled', appSessionId: 'worker-2', requestId: 'run-3' });
  await expect(prompt).toHaveCount(0);
  await expect(page.getByTestId('project-answered')).toHaveCount(0);
});

test("an answer to a worker's request that the connection lost can be given again", async ({
  page,
}) => {
  const bridge = await openProject(page, {
    sessions: [{ ...session, appSessionId: 'worker-2', projectTools: 'worker-4', cwd: '/repo' }],
  });
  bridge.emit({
    type: 'approval.requested',
    request: {
      appSessionId: 'worker-2',
      requestId: 'run-1',
      kind: 'exec',
      title: 'Run a shell command',
      detail: 'npm test',
      canAlwaysAllow: false,
      raw: null,
    },
  });
  const prompt = page.getByTestId('project-prompt');
  await prompt.getByRole('button', { name: 'Allow once' }).click();
  await expect.poll(() => bridge.responses).toHaveLength(1);
  await expect(prompt.getByRole('group')).toHaveAttribute('aria-busy', 'true');
  bridge.drop();
  await expect(prompt.getByRole('group')).toHaveAttribute('aria-busy', 'false');
  await prompt.getByRole('button', { name: 'Allow once' }).click();
  await expect
    .poll(() => bridge.responses)
    .toEqual([
      { requestId: 'run-1', outcome: 'proceed_once' },
      { requestId: 'run-1', outcome: 'proceed_once' },
    ]);
});

test('a gated worker prompt asks once in the chat, as Approve and Deny with no reply', async ({
  page,
}) => {
  const bridge = await openProject(page);
  gateWaiting(bridge);
  const prompt = page.getByTestId('project-prompt');
  await expect(prompt).toHaveCount(1);
  await expect(prompt).toContainText('Parser step 2 wants your approval');
  await expect(prompt).toContainText('deploy: vercel --prod');
  await expect(prompt.getByText('vercel --prod', { exact: true })).toHaveCount(0);
  await expect(prompt.getByRole('button', { name: /Allow once/ })).toHaveCount(0);
  await expect(prompt.getByRole('textbox')).toHaveCount(0);
  await expect(prompt.getByRole('button', { name: /Deny/ })).toBeVisible();
  await prompt.getByRole('button', { name: /Approve/ }).click();
  await expect.poll(() => bridge.answers).toEqual([{ waitingId: 'gate-1', answer: 'Approve' }]);
});

test("a question is answered in the chat by its letter or in the user's own words", async ({
  page,
}) => {
  const bridge = await openProject(page);
  const question = { id: 'q-1', kind: 'question' as const, createdAt: 2 };
  const waiting = [
    { ...question, text: 'Which tokenizer?', options: ['Old', 'New'] },
    { ...question, id: 'q-2', text: 'Keep the flag?', options: ['Yes', 'No'], createdAt: 3 },
  ];
  bridge.emit({ type: 'projects.snapshot', projects: [{ ...PROJECT, waiting }] });
  const prompts = page.getByTestId('project-prompt');
  await expect(prompts).toHaveCount(2);
  // Letters typed in the composer pick nothing.
  await page.getByRole('textbox', { name: 'Message the lead' }).pressSequentially('b');
  const first = prompts.filter({ hasText: 'Which tokenizer?' });
  await first.getByRole('button', { name: /Old/ }).focus();
  await page.keyboard.press('ArrowDown');
  await expect(first.getByRole('button', { name: /New/ })).toBeFocused();
  expect(bridge.answers).toEqual([]);
  await page.keyboard.press('b');
  await expect.poll(() => bridge.answers).toEqual([{ waitingId: 'q-1', answer: 'New' }]);
  const second = prompts.filter({ hasText: 'Keep the flag?' });
  await second.getByRole('textbox', { name: 'Something else' }).fill('Only for one release');
  await page.keyboard.press('Enter');
  await expect
    .poll(() => bridge.answers)
    .toEqual([
      { waitingId: 'q-1', answer: 'New' },
      { waitingId: 'q-2', answer: 'Only for one release' },
    ]);
});

test("a gate carries the worker's request in full and takes the approval, panel hidden", async ({
  page,
}) => {
  const bridge = await openProject(page);
  await page.getByRole('button', { name: 'Hide tasks' }).click();
  // The window never got the request itself, as after a missed event.
  const request = { requestId: 'deploy-1', detail: 'vercel --prod\n--yes' };
  const gate = { id: 'gate-1', kind: 'gate' as const, taskId: 'T2', workerId: 'W2', options: [] };
  const waiting = [{ ...gate, request, text: 'deploy: vercel --prod', createdAt: 2 }];
  bridge.emit({ type: 'projects.snapshot', projects: [{ ...PROJECT, waiting }] });
  const prompt = page.getByTestId('project-prompt').filter({ hasText: 'wants your approval' });
  await expect(prompt.getByLabel('Request')).toHaveText('vercel --prod\n--yes');
  await prompt.getByRole('button', { name: /Approve/ }).click();
  await expect.poll(() => bridge.answers).toEqual([{ waitingId: 'gate-1', answer: 'Approve' }]);
});
