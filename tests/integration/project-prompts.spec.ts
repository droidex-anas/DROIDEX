import { expect, test } from '@playwright/test';
import { session } from '../fixtures/automationFixtures';
import { PROJECT, openProject, gateWaiting, LEAD } from './projectsFixture';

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
  await prompt.getByRole('button', { name: 'Approve' }).click();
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
  await expect(prompt.getByRole('button', { name: 'Approve' })).toHaveCount(0);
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
  await prompt.getByRole('button', { name: 'Approve' }).click();
  await expect.poll(() => bridge.responses).toHaveLength(1);
  await expect(prompt.getByRole('group')).toHaveAttribute('aria-busy', 'true');
  bridge.drop();
  await expect(prompt.getByRole('group')).toHaveAttribute('aria-busy', 'false');
  await prompt.getByRole('button', { name: 'Approve' }).click();
  await expect
    .poll(() => bridge.responses)
    .toEqual([
      { requestId: 'run-1', outcome: 'proceed_once' },
      { requestId: 'run-1', outcome: 'proceed_once' },
    ]);
});

test("a done worker's Auto-fix request is approved in the chat or its panel, which takes no message", async ({
  page,
}) => {
  const bridge = await openProject(page, {
    sessions: [{ ...session, appSessionId: 'worker-1', projectTools: 'worker-3', cwd: '/repo' }],
  });
  bridge.emit({
    type: 'approval.requested',
    request: {
      appSessionId: 'worker-1',
      requestId: 'push-1',
      kind: 'exec',
      title: 'Run a shell command',
      detail: 'git push --force-with-lease\norigin fix/nested-blocks',
      canAlwaysAllow: false,
      raw: null,
    },
  });
  const prompt = page.getByTestId('project-prompt');
  await expect(prompt).toContainText('Parser step 1 needs a permission');
  await expect(prompt.getByLabel('Request')).toHaveText(
    'git push --force-with-lease\norigin fix/nested-blocks',
  );
  await expect(prompt.getByRole('button', { name: 'Approve' })).toBeVisible();
  await prompt.getByRole('button', { name: 'Open Parser step 1' }).click();
  const detail = page.getByTestId('project-worker-detail');
  await expect(detail).toContainText('Done');
  await expect(detail.getByRole('button', { name: 'Allow once' })).toBeVisible();
  await expect(detail.getByRole('textbox')).toHaveCount(0);
  await detail.getByRole('button', { name: 'Allow once' }).click();
  await expect
    .poll(() => bridge.responses)
    .toEqual([{ requestId: 'push-1', outcome: 'proceed_once' }]);
  bridge.emit({ type: 'interaction.cancelled', appSessionId: 'worker-1', requestId: 'push-1' });
  // A request that says nothing of what it would do can only be denied, in the chat.
  bridge.emit({
    type: 'approval.requested',
    request: {
      appSessionId: 'worker-1',
      requestId: 'push-2',
      kind: 'other',
      title: 'Permission required',
      detail: '',
      canAlwaysAllow: false,
      raw: null,
    },
  });
  await expect(prompt.getByRole('button', { name: /Deny/ })).toBeVisible();
  await expect(prompt.getByRole('button', { name: 'Approve' })).toHaveCount(0);
  await expect(detail.getByRole('button', { name: 'Allow once' })).toHaveCount(0);
});

test('a gated worker prompt asks once in the chat, as Approve and Deny with no reply, panel open or hidden', async ({
  page,
}) => {
  const bridge = await openProject(page);
  gateWaiting(bridge);
  await expect(page.getByTestId('sidebar-project-waiting')).toBeVisible();
  const prompt = page.getByTestId('project-prompt');
  await expect(prompt).toHaveCount(1);
  await expect(prompt).toContainText('Parser step 2 wants your approval');
  await expect(prompt).toContainText('deploy: vercel --prod');
  await expect(prompt.getByText('vercel --prod', { exact: true })).toHaveCount(0);
  await expect(prompt.getByRole('button', { name: /Allow once/ })).toHaveCount(0);
  await expect(prompt.getByRole('textbox')).toHaveCount(0);
  await expect(prompt.getByRole('button', { name: /Deny/ })).toBeVisible();
  const panel = page.getByTestId('project-panel');
  await expect(panel.getByRole('button', { name: /Approve|Deny/ })).toHaveCount(0);
  await expect(
    panel
      .getByTestId('project-task')
      .filter({ hasText: 'Parser step 2' })
      .getByTestId('project-worker'),
  ).toHaveCount(2);
  await prompt.getByRole('button', { name: 'Open Parser step 2' }).click();
  await expect(page.getByTestId('project-worker-detail')).toContainText('Working');
  // With the panel hidden, it still asks in the chat.
  await page.getByRole('button', { name: 'Hide tasks' }).click();
  await expect(page.getByTestId('project-panel')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Show tasks' })).toBeFocused();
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
  bridge.emit({ type: 'projects.snapshot', projects: [PROJECT] });
  await expect(prompts).toHaveCount(0);
  const answered = page.getByTestId('project-answered');
  await expect(answered).toHaveCount(2);
  await expect(answered.first()).toContainText('Lead· New');
  await expect(answered.last()).toContainText('Only for one release');
  // The line opens to what was asked.
  await answered.first().getByRole('button').click();
  await expect(answered.first()).toContainText('Which tokenizer?');
});

test('an archived project shows what waits but takes no answer', async ({ page }) => {
  const bridge = await openProject(page);
  const question = { id: 'q-1', kind: 'question' as const, taskId: 'T2', createdAt: 2 };
  const waiting = [{ ...question, text: 'Which tokenizer?', options: ['Old', 'New'] }];
  bridge.emit({ type: 'projects.snapshot', projects: [{ ...PROJECT, archivedAt: 3, waiting }] });
  const prompt = page.getByTestId('project-prompt');
  await expect(prompt).toContainText('Which tokenizer?');
  await expect(prompt).toContainText('Unarchive the project to answer.');
  await expect(prompt.getByRole('button')).toHaveCount(0);
  await expect(prompt.getByRole('textbox')).toHaveCount(0);
});

test("the lead's chat shows a wake's answer as the answered question, not as the user's words", async ({
  page,
}) => {
  const base = {
    appSessionId: LEAD.appSessionId,
    sourceSessionId: LEAD.appSessionId,
    role: 'primary' as const,
  };
  const wake = [
    'From DROIDEX, not the user: your Project woke you.',
    'This is wake 2 of 30 on the current goal.',
    '',
    'The user sent a message (wake 0b6adf21-0000-4000-8000-000000000001):',
    'You asked: Which tokenizer?',
    'The user answered: The new one',
    '',
  ].join('\n');
  await openProject(page, {
    project: { ...PROJECT, lead: { provider: 'droid', appSessionId: LEAD.appSessionId } },
    lead: {
      session: LEAD,
      transcript: [
        { ...base, id: 'ask', kind: 'text', author: 'user', text: 'Rewrite the parser', ts: 1 },
        { ...base, id: 'asking', kind: 'text', text: 'One question first.', ts: 2 },
        { ...base, id: 'wake', kind: 'text', author: 'user', text: wake, ts: 3 },
        { ...base, id: 'reply', kind: 'text', text: 'Switching to the new tokenizer.', ts: 4 },
      ],
    },
  });
  const chat = page.getByRole('region', { name: 'Project chat' });
  const answered = chat.getByTestId('project-answered');
  await expect(answered).toContainText('The new one');
  await answered.getByRole('button').click();
  await expect(answered).toContainText('Which tokenizer?');
  await expect(chat.getByText(/You asked:/)).toHaveCount(0);
  await expect(chat.getByText('Switching to the new tokenizer.')).toBeVisible();
});

test('a long gate reads in full in the chat, and the composer stays on screen', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1200, height: 600 });
  const bridge = await openProject(page);
  const gate = { id: 'gate-1', kind: 'gate' as const, taskId: 'T2', workerId: 'W2', options: [] };
  const text = `deploy: ${'vercel --prod --yes '.repeat(200)}`;
  const waiting = [{ ...gate, text, createdAt: 2 }];
  bridge.emit({ type: 'projects.snapshot', projects: [{ ...PROJECT, waiting }] });
  const prompt = page.getByTestId('project-prompt');
  // It reads in a block of its own height, scrolled from the keyboard too.
  const request = prompt.getByRole('region', { name: 'Approval' });
  await expect(request).toHaveText(text);
  expect((await request.boundingBox())?.height).toBeLessThanOrEqual(192);
  await request.focus();
  await page.keyboard.press('End');
  await expect.poll(() => request.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
  const send = await page.getByRole('button', { name: 'Send to the lead' }).boundingBox();
  expect((send?.y ?? 0) + (send?.height ?? 0)).toBeLessThanOrEqual(600);
  await prompt.getByRole('button', { name: /Approve/ }).click();
  await expect.poll(() => bridge.answers).toEqual([{ waitingId: 'gate-1', answer: 'Approve' }]);
  // Settled, it goes; the lead's chat keeps the answer, so nothing reads as answered before that.
  bridge.emit({ type: 'projects.snapshot', projects: [PROJECT] });
  await expect(prompt).toHaveCount(0);
  await expect(page.getByTestId('project-answered')).toHaveCount(0);
});

test("a gate on a worker's later request shows that request in full and takes the approval, panel hidden", async ({
  page,
}) => {
  const bridge = await openProject(page);
  await page.getByRole('button', { name: 'Hide tasks' }).click();
  const gate = { id: 'gate-1', kind: 'gate' as const, taskId: 'T2', workerId: 'W2', options: [] };
  const waiting = [{ ...gate, requestId: 'deploy-1', text: 'deploy: vercel --prod', createdAt: 2 }];
  bridge.emit({ type: 'projects.snapshot', projects: [{ ...PROJECT, waiting }] });
  const prompt = page.getByTestId('project-prompt').filter({ hasText: 'wants your approval' });
  // Until the worker's request itself reaches the window, the gate can only be denied.
  await expect(prompt).toContainText("This window doesn't have the worker's request");
  await expect(prompt.getByRole('button', { name: /Approve/ })).toHaveCount(0);
  const request = { appSessionId: 'worker-2', kind: 'exec' as const, canAlwaysAllow: false };
  for (const [requestId, detail] of [
    ['run-1', 'npm test'],
    ['deploy-1', 'vercel --prod\n--yes'],
  ])
    bridge.emit({
      type: 'approval.requested',
      request: { ...request, requestId, detail, title: 'Run a shell command', raw: null },
    });
  await expect(prompt.getByLabel('Request')).toHaveText('vercel --prod\n--yes');
  await prompt.getByRole('button', { name: /Approve/ }).click();
  await expect.poll(() => bridge.answers).toEqual([{ waitingId: 'gate-1', answer: 'Approve' }]);
});

test('a failure keeps asking until the lead settles it, once the user has told the lead', async ({
  page,
}) => {
  const bridge = await openProject(page);
  const failure = { id: 'f-1', kind: 'failure' as const, taskId: 'T2', options: [], createdAt: 2 };
  const waiting = [{ ...failure, text: 'T2 hit its usage limit.' }];
  bridge.emit({ type: 'projects.snapshot', projects: [{ ...PROJECT, waiting }] });
  const prompt = page.getByTestId('project-prompt');
  await prompt.getByRole('textbox', { name: 'Tell the lead what to do' }).fill('Wait an hour');
  await page.keyboard.press('Enter');
  await expect.poll(() => bridge.answers).toEqual([{ waitingId: 'f-1', answer: 'Wait an hour' }]);
  await expect(prompt).toContainText(
    'Sent to the lead. This stays open until the lead settles it.',
  );
  await expect(prompt.getByRole('textbox')).toHaveCount(0);
  await expect(page.getByTestId('project-answered')).toContainText('Wait an hour');
});

test("a failure's one-tap options also take the user's own words for the lead", async ({
  page,
}) => {
  const bridge = await openProject(page);
  const options = ['Move to Codex', 'Keep it paused'];
  const failure = { id: 'f-2', kind: 'failure' as const, taskId: 'T2', options, createdAt: 2 };
  const waiting = [{ ...failure, text: 'T2 stopped on Claude Code.' }];
  bridge.emit({ type: 'projects.snapshot', projects: [{ ...PROJECT, waiting }] });
  const prompt = page.getByTestId('project-prompt');
  await expect(prompt).toContainText('Keep it paused');
  await prompt.getByRole('textbox', { name: 'Tell the lead what to do' }).fill('Carry on there');
  await page.keyboard.press('Enter');
  await expect.poll(() => bridge.answers).toEqual([{ waitingId: 'f-2', answer: 'Carry on there' }]);
  await expect(page.getByTestId('project-answered')).toContainText('Carry on there');
});

test('a reopened lead chat keeps each answer the user gave, as the answered prompt', async ({
  page,
}) => {
  const base = {
    appSessionId: LEAD.appSessionId,
    sourceSessionId: LEAD.appSessionId,
    role: 'primary' as const,
  };
  const kept = (id: string, prompt: string, answer: string, ts: number) => ({
    ...base,
    id,
    kind: 'status' as const,
    text: `Asked: ${prompt}\nAnswered: ${answer}`,
    ts,
  });
  await openProject(page, {
    project: { ...PROJECT, lead: { provider: 'droid', appSessionId: LEAD.appSessionId } },
    lead: {
      session: LEAD,
      transcript: [
        { ...base, id: 'ask', kind: 'text', author: 'user', text: 'Rewrite the parser', ts: 1 },
        { ...base, id: 'reply', kind: 'text', text: 'Starting T2.', ts: 2 },
        kept('gate', 'T2/W2 wants to deploy: vercel --prod', 'Approve', 3),
        kept('cap', 'The lead woke 30 times on this goal.', 'Continue', 4),
        { ...base, id: 'wake', kind: 'text', author: 'user', text: 'Carry on', ts: 5 },
        kept('run', 'Run a shell command', 'Allow once', 6),
      ],
    },
  });
  const chat = page.getByRole('region', { name: 'Project chat' });
  const answered = chat.getByTestId('project-answered');
  await expect(answered).toHaveCount(3);
  await expect(answered.nth(0)).toContainText('Parser step 2· Approved');
  await expect(answered.nth(1)).toContainText('Continue');
  await expect(answered.nth(2)).toContainText('Approved');
  await answered.nth(0).getByRole('button').click();
  await expect(answered.nth(0)).toContainText('Deploy vercel --prod');
  await expect(chat.getByText(/^Asked:/)).toHaveCount(0);
  await expect(chat.getByText('Carry on')).toBeVisible();
});

test('the header shows what waits on the user, panel open or hidden, and leads to it', async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.setViewportSize({ width: 1200, height: 700 });
  const transcript = Array.from({ length: 60 }, (_, index) => ({
    id: `line-${String(index)}`,
    appSessionId: LEAD.appSessionId,
    sourceSessionId: LEAD.appSessionId,
    role: 'primary' as const,
    kind: 'text' as const,
    ...(index % 2 ? {} : { author: 'user' as const }),
    text: `Lead line ${String(index)}\n\nwith a second paragraph`,
    ts: 1_000 + index,
  }));
  const project = {
    ...PROJECT,
    lead: { provider: 'droid' as const, appSessionId: LEAD.appSessionId },
  };
  const bridge = await openProject(page, { project, lead: { session: LEAD, transcript } });
  const bell = page.getByRole('button', { name: /^Needs you/ });
  await expect(bell).toHaveCount(0);
  const question = { id: 'q-1', kind: 'question' as const, taskId: 'T2', createdAt: 2 };
  const waiting = [{ ...question, text: 'Which tokenizer?', options: ['Old', 'New'] }];
  bridge.emit({ type: 'projects.snapshot', projects: [{ ...project, waiting }] });
  await expect(bell).toHaveAccessibleName('Needs you: 1');
  await page.getByRole('button', { name: 'Hide tasks' }).click();
  await expect(bell).toBeVisible();
  const chat = page.getByRole('region', { name: 'Project chat' });
  await chat
    .locator('.overflow-y-auto')
    .first()
    .evaluate((el) => {
      el.scrollTop = 0;
    });
  const prompt = page.getByTestId('project-prompt');
  await expect(prompt).not.toBeInViewport();
  // The bell opens the panel at Needs you; its row leads to the card in the chat.
  await bell.focus();
  await page.keyboard.press('Enter');
  const needsYou = page.getByTestId('project-needs-you');
  await expect(needsYou).toBeFocused();
  await needsYou.getByRole('button', { name: /^Answer Parser step 2, / }).click();
  await expect(prompt).toBeInViewport();
  await expect(prompt.getByRole('group')).toBeFocused();
  // Focus moved with it: Tab goes on to the first answer.
  await page.keyboard.press('Tab');
  await expect(prompt.getByRole('button', { name: /Old/ })).toBeFocused();
  bridge.emit({ type: 'projects.snapshot', projects: [{ ...project, archivedAt: 3, waiting }] });
  await expect(bell).toHaveCount(0);
});
