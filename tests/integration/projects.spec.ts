import { expect, test } from '@playwright/test';
import type { ProjectView } from '@droidex/protocol';
import { PROJECT, openProject, LEAD, savedDoc } from './projectsFixture';

test('words typed while a message is on its way to the lead stay in the composer', async ({
  page,
}) => {
  const bridge = await openProject(page);
  bridge.hold('project.message');
  const composer = page.getByRole('textbox', { name: 'Message the lead' });
  await composer.fill('Use the new tokenizer');
  await page.getByRole('button', { name: 'Send to the lead' }).click();
  await expect.poll(() => bridge.messages).toEqual(['Use the new tokenizer']);
  await composer.fill('Use the new tokenizer, and keep the old tests');
  bridge.release();
  await expect(page.getByRole('button', { name: 'Send to the lead' })).toBeEnabled();
  await expect(composer).toHaveText('Use the new tokenizer, and keep the old tests');
});

test("a finished worker's handoff opens in the panel, and Back leads home", async ({ page }) => {
  await openProject(page);
  const panel = page.getByTestId('project-panel');
  await panel.getByRole('button', { name: /^Open Parser step 1, / }).click();
  await expect(panel.getByRole('heading', { name: 'Parser step 1' })).toBeVisible();
  const detail = panel.getByTestId('project-worker-detail');
  await expect(detail).toContainText('Done');
  await expect(detail.getByRole('textbox', { name: 'Prompt' })).toHaveCount(0);
  await detail.getByRole('button', { name: 'Open full' }).click();
  await expect(panel.getByRole('heading', { name: 'Handoff for Parser step 1' })).toBeVisible();
  await expect(panel.getByTestId('project-handoff')).toContainText(
    'The parser handles nested blocks.',
  );
  await panel.getByRole('button', { name: 'Back' }).click();
  await expect(detail).toBeVisible();
  await panel.getByRole('button', { name: 'Back' }).click();
  await expect(panel.getByRole('heading', { name: 'Tasks' })).toBeFocused();
});

test('Done shows its five latest tasks until all are asked for, also after opening one', async ({
  page,
}) => {
  const [finished] = PROJECT.tasks;
  const tasks = Array.from({ length: 7 }, (_, index) => ({
    ...finished,
    id: `T${String(index + 1)}`,
    title: `Step ${String(index + 1)}`,
    resolvedAt: index + 1,
    workers: finished.workers.map((worker) => ({
      ...worker,
      id: `W${String(index + 1)}`,
      appSessionId: `done-${String(index + 1)}`,
    })),
  }));
  await openProject(page, { project: { ...PROJECT, tasks } });
  const panel = page.getByTestId('project-panel');
  const rows = panel.getByRole('region', { name: 'Done' }).getByTestId('project-task');
  await expect(rows).toHaveText(['Step 7', 'Step 6', 'Step 5', 'Step 4', 'Step 3']);
  await panel.getByRole('button', { name: 'Show all 7' }).click();
  await rows.last().getByRole('button').click();
  await panel.getByRole('button', { name: 'Back' }).click();
  await expect(rows).toHaveCount(7);
  await panel.getByRole('button', { name: 'Show fewer' }).click();
  await expect(rows).toHaveCount(5);
});

test('a task with several workers lists each under it and opens the one picked', async ({
  page,
}) => {
  const bridge = await openProject(page);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(PROJECT.name);
  await expect(page.getByTestId('sidebar-project-waiting')).toHaveCount(0);
  const panel = page.getByTestId('project-panel');
  await expect(panel.getByRole('tab')).toHaveCount(0);
  const task = panel.getByTestId('project-task').filter({ hasText: 'Parser step 2' });
  // The pull request shows once, on its task's row.
  await expect(panel.getByRole('button', { name: 'Open pull request #7' })).toHaveCount(1);
  await expect(task.getByRole('button', { name: 'Open pull request #7' })).toHaveCount(1);

  await expect(task.getByTestId('project-worker')).toHaveCount(2);
  await expect(
    task.getByRole('button', { name: 'Open Parser step 2 on Droid', exact: true }),
  ).toHaveCount(1);
  await task.getByRole('button', { name: 'Open Review parser changes on Claude Code' }).click();
  const detail = panel.getByTestId('project-worker-detail');
  await expect(panel.getByRole('heading', { name: 'Review parser changes' })).toBeVisible();
  await expect(detail.getByRole('textbox', { name: 'Prompt' })).toContainText(
    'Message Review parser changes',
  );
  // A working worker's open PR is a card that opens it, with the Auto-fix switch under it.
  await expect(detail.getByRole('button', { name: 'Open pull request #7' })).toBeVisible();
  await expect(detail.getByRole('switch', { name: 'Auto-fix PR #7: Off' })).toBeVisible();

  await expect(page.getByTestId('sidebar-project-watching')).toHaveCount(0);
  bridge.emit({
    type: 'pr_autofix.updated',
    appSessionId: 'worker-3',
    watch: {
      appSessionId: 'worker-3',
      repoCwd: '/repo',
      prUrl: 'https://github.com/o/r/pull/7',
      prNumber: 7,
      enabled: true,
      status: 'watching',
      maxWakes: 10,
      wakesUsed: 0,
    },
  });
  await expect(page.getByTestId('sidebar-project-watching')).toBeVisible();

  // Once the watch reads the PR merged, the card only links out.
  bridge.emit({
    type: 'pr_autofix.updated',
    appSessionId: 'worker-3',
    watch: {
      appSessionId: 'worker-3',
      repoCwd: '/repo',
      prUrl: 'https://github.com/o/r/pull/7',
      prNumber: 7,
      prState: 'MERGED',
      enabled: false,
      status: 'stopped',
      maxWakes: 10,
      wakesUsed: 0,
    },
  });
  await expect(detail.getByRole('button', { name: 'Open pull request #7' })).toBeVisible();
  await expect(detail.getByRole('switch', { name: /Auto-fix PR/ })).toHaveCount(0);
  await expect(page.getByTestId('sidebar-project-watching')).toHaveCount(0);
});

test('a task whose workers finished says what it waits for while the lead sleeps', async ({
  page,
}) => {
  const [done, building] = PROJECT.tasks;
  const pullRequest = (number: number) => `https://github.com/o/r/pull/${String(number)}`;
  const project: ProjectView = {
    ...PROJECT,
    lead: { provider: 'droid', appSessionId: LEAD.appSessionId },
    tasks: [
      done,
      {
        ...building,
        workers: building.workers.map((worker, index) => ({
          ...worker,
          state: 'done',
          pullRequestUrl: pullRequest(7 + index),
        })),
      },
    ],
  };
  const bridge = await openProject(page, { project, lead: { session: LEAD, transcript: [] } });
  const row = page.getByTestId('project-task').filter({ hasText: 'Parser step 2' });
  const readPullRequest = (worker: number, prState: 'MERGED' | 'CLOSED') => {
    const appSessionId = `worker-${String(worker)}`;
    bridge.emit({
      type: 'pr_autofix.updated',
      appSessionId,
      watch: {
        appSessionId,
        repoCwd: '/repo',
        prUrl: pullRequest(worker + 5),
        prNumber: worker + 5,
        prState,
        enabled: false,
        status: 'stopped',
        maxWakes: 10,
        wakesUsed: 0,
      },
    });
  };
  // The row keeps to the pull request still open, whichever worker's merged first.
  await expect(row).toContainText('Waiting on its pull request');
  await expect(row).toContainText('#8');
  readPullRequest(3, 'MERGED');
  await expect(row).toContainText('#7');
  await expect(row).toContainText('Waiting on its pull request');
  await expect(row.locator('.shimmer-text')).toHaveCount(0);
  readPullRequest(2, 'CLOSED');
  await expect(row).toContainText('Waiting for the lead');
  await expect(row).toContainText('#8 · Merged');

  const lead = { ...LEAD, phase: 'running' as const, streaming: true };
  bridge.emit({ type: 'session.updated', session: lead });
  await expect(row.locator('.shimmer-text')).toHaveText('The lead is checking the result');
});

test('a lead question about a paused task asks in the chat, and the panel only marks the task', async ({
  page,
}) => {
  const project: ProjectView = {
    ...PROJECT,
    tasks: [
      ...PROJECT.tasks,
      {
        id: 'T3',
        title: 'Parser step 3',
        state: 'paused',
        workers: [
          {
            id: 'W4',
            title: 'Parser step 3',
            label: 'builder',
            harness: 'droid',
            appSessionId: 'worker-4',
            state: 'paused',
          },
        ],
      },
    ],
  };
  const bridge = await openProject(page, { project });
  const question = {
    id: 'q-1',
    kind: 'question' as const,
    taskId: 'T3',
    options: [],
    createdAt: 2,
  };
  const waiting = [{ ...question, text: 'Should the old tokenizer stay behind a flag?' }];
  bridge.emit({ type: 'projects.snapshot', projects: [{ ...project, waiting }] });
  const prompt = page.getByRole('region', { name: 'Project chat' }).getByTestId('project-prompt');
  await expect(prompt).toContainText('Lead asked you a question');
  await expect(prompt).toContainText('Should the old tokenizer stay behind a flag?');
  const panel = page.getByTestId('project-panel');
  const needsYou = panel.getByTestId('project-needs-you');
  // Listed once, as where it stands: under Needs you, not again under Paused, asking nothing there.
  await expect(needsYou.getByTestId('project-task')).toContainText('Asked you a question');
  await expect(needsYou).not.toContainText('Should the old tokenizer');
  await expect(panel.getByRole('textbox')).toHaveCount(0);
  await expect(panel.getByRole('region', { name: 'Paused' })).toHaveCount(0);
  // Its row leads to the card in the chat; its face opens the worker.
  await needsYou.getByRole('button', { name: /^Answer Parser step 3, / }).click();
  await expect(prompt.getByRole('group')).toBeFocused();
  await needsYou.getByTestId('project-worker').click();
  await expect(panel.getByTestId('project-worker-detail')).toContainText('Paused');
});

test('a task waiting on the user keeps its workers and outputs in the panel while its gates ask in the chat', async ({
  page,
}) => {
  const worker = (id: string, state: 'waiting on you' | 'done') =>
    ({
      id,
      title: 'Parser step 3',
      label: 'builder',
      harness: 'droid',
      appSessionId: `session-${id}`,
      state,
    }) as const;
  const project: ProjectView = {
    ...PROJECT,
    tasks: [
      ...PROJECT.tasks,
      {
        id: 'T3',
        title: 'Parser step 3',
        state: 'waiting on you',
        workers: [worker('W4', 'waiting on you'), worker('W5', 'done')],
      },
    ],
  };
  const report = savedDoc('report', 'Tokenizer report', 'session-W5');
  const bridge = await openProject(page, { project, artifacts: [report] });
  const ask = { kind: 'gate' as const, taskId: 'T3', workerId: 'W4', options: [], createdAt: 2 };
  const waiting = [
    { ...ask, id: 'gate-1', text: 'deploy: vercel --prod' },
    { ...ask, id: 'gate-2', text: 'npm publish' },
  ];
  bridge.emit({ type: 'projects.snapshot', projects: [{ ...project, waiting }] });
  const chat = page.getByRole('region', { name: 'Project chat' });
  await expect(chat.getByTestId('project-prompt')).toHaveCount(2);
  await expect(chat.getByTestId('project-waiting')).toContainText('npm publish');
  const panel = page.getByTestId('project-panel');
  const needsYou = panel.getByTestId('project-needs-you');
  await expect(needsYou.getByTestId('project-task')).toHaveCount(1);
  // The row shows who has the task now; the finished run's report stays in Outputs.
  const workers = needsYou.getByTestId('project-worker');
  await expect(workers).toHaveCount(1);
  await expect(
    panel
      .getByRole('region', { name: 'Outputs' })
      .getByRole('button', { name: 'Open Tokenizer report' }),
  ).toBeVisible();
  await workers.click();
  await expect(panel.getByTestId('project-worker-detail')).toContainText('Waiting for you');
});

test('outputs are listed by task in the panel and open full size over the Project', async ({
  page,
}) => {
  const artifacts = [
    savedDoc('report', 'Tokenizer report', 'worker-1'),
    ...['Goal', 'Notes', 'Risks', 'Sizes'].map((title) => savedDoc(title, title)),
  ];
  await openProject(page, { artifacts });
  const panel = page.getByTestId('project-panel');
  await panel.getByRole('button', { name: 'Show all 5' }).click();
  await expect(panel.getByRole('region', { name: 'Lead' }).getByRole('listitem')).toHaveCount(4);
  await panel
    .getByRole('region', { name: 'Parser step 1' })
    .getByRole('button', { name: 'Open Tokenizer report' })
    .click();
  await expect(panel.getByTestId('project-artifact')).toContainText('Tokenizer report in full');

  const fullSize = panel.getByRole('button', { name: 'Open full size' });
  await fullSize.click();
  const viewer = page.getByRole('dialog', { name: 'Tokenizer report' });
  await expect(viewer.getByRole('button', { name: 'Close' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(viewer).toHaveCount(0);
  await expect(fullSize).toBeFocused();
  await expect(panel.getByTestId('project-artifact')).toBeVisible();
});

test('deleting asks first, and Cancel gives focus back to the project menu', async ({ page }) => {
  await openProject(page);
  const options = page.getByRole('button', { name: 'Project options' });
  await options.click();
  await page.getByRole('menuitem', { name: 'Delete project…' }).click();
  const dialog = page.getByRole('alertdialog');
  await expect(dialog).toContainText('Delete Parser rewrite?');
  await expect(dialog.getByRole('button', { name: 'Cancel', exact: true })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(dialog).toHaveCount(0);
  await expect(options).toBeFocused();
});

test('a Project deleted from its sidebar row asks first, then hands focus to the next row', async ({
  page,
}) => {
  const bridge = await openProject(page);
  const next: ProjectView = { ...PROJECT, id: 'project-2', name: 'Docs refresh' };
  bridge.emit({ type: 'projects.snapshot', projects: [PROJECT, next] });
  await page.getByRole('button', { name: 'Options for Parser rewrite' }).click();
  await page.getByRole('menuitem', { name: 'Delete project…' }).click();
  const dialog = page.getByRole('alertdialog');
  bridge.hold('project.delete');
  const confirm = dialog.getByRole('button', { name: 'Delete project' });
  await confirm.click();
  // The row goes before the reply arrives.
  await expect(page.getByTestId('sidebar-project')).toHaveCount(1);
  await page.keyboard.press('Tab');
  await expect(confirm).toBeFocused();
  bridge.release();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByText('This project no longer exists')).toHaveCount(0);
  await expect(
    page.getByTestId('sidebar-project').filter({ hasText: 'Docs refresh' }),
  ).toBeFocused();
});

test('deleting the last Project keeps its dialog busy until the reply, then focuses New project', async ({
  page,
}) => {
  const bridge = await openProject(page);
  await page.getByRole('button', { name: 'Options for Parser rewrite' }).click();
  await page.getByRole('menuitem', { name: 'Delete project…' }).click();
  const dialog = page.getByRole('alertdialog');
  bridge.hold('project.delete');
  await dialog.getByRole('button', { name: 'Delete project' }).click();
  await expect(page.getByTestId('sidebar-project')).toHaveCount(0);
  await expect(dialog).toHaveAttribute('aria-busy', 'true');
  bridge.release();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'New project' })).toBeFocused();
});

test('a task no worker has started shows what done means from the keyboard', async ({ page }) => {
  const bridge = await openProject(page);
  bridge.emit({
    type: 'projects.snapshot',
    projects: [
      {
        ...PROJECT,
        tasks: [
          ...PROJECT.tasks,
          { id: 'T3', title: 'Parser step 3', state: 'planned', workers: [] },
        ],
      },
    ],
  });
  const row = page.getByRole('group', { name: 'Parser step 3, Not started yet' });
  // Focus that follows a key press is keyboard focus, which shows the card.
  await page.keyboard.press('Shift');
  await row.focus();
  await expect(page.getByRole('tooltip')).toContainText('Done when Tests pass');
  await expect(row).toBeFocused();
});

test('on a narrow window the panel resizes within the room it is shown in', async ({ page }) => {
  await page.setViewportSize({ width: 1000, height: 800 });
  await openProject(page);
  const panel = page.getByTestId('project-panel');
  const handle = panel.getByRole('separator', { name: 'Resize tasks panel' });
  const view = await page.getByTestId('project-view').boundingBox();
  const max = Number(await handle.getAttribute('aria-valuemax'));
  expect(max).toBe(Math.floor((view?.width ?? 0) * 0.45));
  await handle.focus();
  await page.keyboard.press('End');
  await expect(handle).toHaveAttribute('aria-valuenow', String(max));
  expect(Math.round((await panel.boundingBox())?.width ?? 0)).toBe(max);

  // Narrower still, the share is less than the panel's least width, and the share wins.
  await page.setViewportSize({ width: 760, height: 800 });
  const narrow = Math.floor(
    ((await page.getByTestId('project-view').boundingBox())?.width ?? 0) * 0.45,
  );
  expect(narrow).toBeLessThan(280);
  for (const bound of ['aria-valuemin', 'aria-valuemax', 'aria-valuenow'])
    await expect(handle).toHaveAttribute(bound, String(narrow));
  expect(Math.round((await panel.boundingBox())?.width ?? 0)).toBe(narrow);
});

const GLM = {
  id: 'glm-5.3',
  displayName: 'GLM-5.3 [Z.AI Coding Plan]',
  isCustom: false,
  isDefault: true,
};

test('a long lead chat scrolls inside the view and keeps the composer on screen', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1200, height: 700 });
  const transcript = Array.from({ length: 80 }, (_, index) => ({
    id: `line-${String(index)}`,
    appSessionId: LEAD.appSessionId,
    sourceSessionId: LEAD.appSessionId,
    role: 'primary' as const,
    kind: 'text' as const,
    ...(index % 2 ? {} : { author: 'user' as const }),
    text: `Lead line ${String(index)}\n\nwith a second paragraph`,
    ts: 1_000 + index,
  }));
  await openProject(page, {
    project: { ...PROJECT, lead: { provider: 'droid', appSessionId: LEAD.appSessionId } },
    lead: { session: LEAD, transcript },
  });
  const chat = page.getByRole('region', { name: 'Project chat' });
  await expect(chat.getByText('Lead line 79', { exact: true })).toBeVisible();
  const feed = chat.locator('.overflow-y-auto').first();
  const sizes = await feed.evaluate((el) => ({ scroll: el.scrollHeight, client: el.clientHeight }));
  expect(sizes.scroll).toBeGreaterThan(sizes.client);
  await feed.evaluate((el) => {
    el.scrollTop = 0;
  });
  await expect(chat.getByText('Lead line 79', { exact: true })).not.toBeInViewport();
  const composer = await chat.getByRole('textbox', { name: 'Prompt' }).boundingBox();
  expect(composer).not.toBeNull();
  expect((composer?.y ?? 0) + (composer?.height ?? 0)).toBeLessThanOrEqual(700);
  await expect(page.getByTestId('project-panel')).toBeInViewport();
});

test("a lead on another harness carries on below the old lead's chat, which stays on screen", async ({
  page,
}) => {
  const said = (appSessionId: string, id: string, text: string, author?: 'user') => ({
    id,
    appSessionId,
    sourceSessionId: appSessionId,
    role: 'primary' as const,
    kind: 'text' as const,
    ...(author && { author }),
    text,
    ts: 1,
  });
  const droid = { provider: 'droid' as const, appSessionId: LEAD.appSessionId };
  const bridge = await openProject(page, {
    project: { ...PROJECT, lead: droid },
    lead: {
      session: { ...LEAD, phase: 'running', streaming: true },
      transcript: [said(LEAD.appSessionId, 'old', 'Parser step 2 is building.')],
    },
  });
  const chat = page.getByRole('region', { name: 'Project chat' });
  const old = chat.getByText('Parser step 2 is building.');
  await expect(old).toBeVisible();
  await chat.getByRole('textbox', { name: 'Prompt' }).fill('Also update the changelog');
  await page.keyboard.press('ControlOrMeta+Enter');
  const queued = chat.getByText('Also update the changelog');
  await expect(chat.getByText('Queued · sends after the current turn')).toBeVisible();

  // The divider stands where the new lead will speak.
  bridge.emit({
    type: 'projects.snapshot',
    projects: [{ ...PROJECT, lead: { provider: 'codex' }, earlierLeads: [droid] }],
  });
  const divider = chat.getByRole('separator', { name: /^Switched to Codex/ });
  await expect(divider).toBeVisible();
  await expect(old).toBeVisible();
  await chat.getByRole('textbox', { name: 'Message the lead' }).fill('Keep step 2 small');

  // Its chat opens, and nothing blanks while that chat's history is on its way.
  const next = {
    ...LEAD,
    appSessionId: 'lead-3',
    provider: 'codex' as const,
    providerSessionId: 'codex-lead',
    goal: '',
    phase: 'running' as const,
    streaming: true,
  };
  bridge.emit({ type: 'session.created', clientRef: 'project-lead', session: next });
  bridge.emit({
    type: 'projects.snapshot',
    projects: [
      {
        ...PROJECT,
        lead: { provider: 'codex', appSessionId: next.appSessionId },
        earlierLeads: [droid],
      },
    ],
  });
  // What was typed meanwhile, or queued for the old lead, moves into the new lead's composer.
  await expect(chat.getByRole('textbox', { name: 'Prompt' })).toHaveText('Keep step 2 small');
  await expect(queued).toBeVisible();
  await expect(old).toBeVisible();
  await expect(chat.getByText('Loading conversation…')).toHaveCount(0);
  await expect(divider).toBeVisible();

  const wake = `From DROIDEX, not the user: your Project woke you.\n\nA worker reported (wake 0b0e8d1c-5a7f-4c3e-9d2a-1f6b7c8d9e0f):\nYou are the Project's lead now: the user moved the lead to you from another chat, which has stopped.\n`;
  bridge.emit({ type: 'event.appended', event: said(next.appSessionId, 'wake', wake, 'user') });
  bridge.emit({
    type: 'event.appended',
    event: said(next.appSessionId, 'reply', 'Picking up step 2.'),
  });
  await expect(chat.getByText("Carries on from the Project's notes and plan")).toBeVisible();
  await expect(chat.getByText('Picking up step 2.')).toBeVisible();
  await expect(old).toBeVisible();
  await expect(chat.getByTestId('project-lead-switch')).toHaveCount(1);
});

test("the lead's chip and the picker it opens name the same model", async ({ page }) => {
  const bridge = await openProject(page, {
    project: { ...PROJECT, lead: { provider: 'droid', modelId: GLM.id } },
  });
  const minimax = { id: 'minimax-m3', displayName: 'MiniMax M3', isCustom: false };
  bridge.emit({ type: 'catalog.updated', catalog: 'models', items: [GLM, minimax] });
  const ready = { readiness: 'ready', models: [] } as const;
  bridge.emit({
    type: 'provider.status',
    statuses: [
      { provider: 'droid', ...ready },
      { provider: 'claude', readiness: 'unauthenticated', models: [] },
      { provider: 'codex', ...ready },
    ],
  });
  const chip = page.getByRole('button', { name: /GLM-5\.3/ });
  await expect(chip).toHaveText('GLM-5.3 [Z.AI Coding Plan]');
  await chip.hover();
  await expect(page.getByRole('tooltip')).toHaveText('Lead: Droid · GLM-5.3 [Z.AI Coding Plan]');

  await chip.click();
  const picker = page.getByRole('dialog', { name: 'Lead model' });
  await expect(picker.getByRole('option', { selected: true })).toHaveText(
    'GLM-5.3 [Z.AI Coding Plan]',
  );
  // A new model restarts the lead, so the arrows only move the highlight:
  // closing sends nothing, nor does choosing the model the lead runs on.
  await page.keyboard.press('ArrowDown');
  await expect(picker.getByRole('option', { selected: true })).toHaveText('MiniMax M3');
  await page.keyboard.press('Escape');
  await expect(picker).toBeHidden();
  await chip.click();
  await picker.getByRole('option', { selected: true }).click();
  // Enter chooses the highlighted model, once.
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect.poll(() => bridge.leadSets).toEqual([{ provider: 'droid', modelId: 'minimax-m3' }]);

  // A harness that cannot run takes focus, so its reason can be read, and is never chosen.
  const droid = picker.getByRole('radio', { name: 'Droid' });
  await droid.focus();
  await page.keyboard.press('ArrowRight');
  await expect(picker.getByRole('radio', { name: /Claude/ })).toBeFocused();
  await expect(droid).toBeChecked();
  await page.keyboard.press('ArrowRight');
  await expect(picker.getByRole('radio', { name: 'Codex' })).toBeChecked();
});

test('Open on a handoff the lead read shows it in the Tasks panel, even when hidden', async ({
  page,
}) => {
  const base = {
    appSessionId: LEAD.appSessionId,
    sourceSessionId: LEAD.appSessionId,
    role: 'primary' as const,
    toolUseId: 'read-1',
  };
  const path = 'tasks/T1/workers/W1/HANDOFF.md';
  await openProject(page, {
    project: { ...PROJECT, lead: { provider: 'droid', appSessionId: LEAD.appSessionId } },
    lead: {
      session: LEAD,
      transcript: [
        { ...base, id: 'ask', kind: 'text', author: 'user', text: 'How did T1 go?', ts: 1 },
        {
          ...base,
          id: 'call',
          kind: 'tool_call',
          toolName: 'droidex-project___read_handoff',
          toolArgs: { task: 'T1' },
          ts: 2,
        },
        {
          ...base,
          id: 'result',
          kind: 'tool_result',
          text: JSON.stringify({ task: 'T1', path, content: 'Nested blocks parse.' }),
          ts: 3,
        },
        { ...base, id: 'reply', kind: 'text', text: 'T1 is done.', ts: 4 },
      ],
    },
  });
  await page.getByRole('button', { name: 'Hide tasks' }).click();
  const chat = page.getByRole('region', { name: 'Project chat' });
  await chat.getByRole('button', { name: 'Worked' }).click();
  await chat.getByRole('button', { name: 'Read', exact: true }).click();
  await chat.getByRole('button', { name: 'Open', exact: true }).click();
  const panel = page.getByTestId('project-panel');
  await expect(panel.getByRole('heading', { name: 'Handoff for Parser step 1' })).toBeVisible();
  await expect(panel.getByTestId('project-handoff')).toContainText(
    'The parser handles nested blocks.',
  );
  // Opening what the panel already shows adds no step to go Back through.
  await chat.getByRole('button', { name: 'Open', exact: true }).click();
  await panel.getByRole('button', { name: 'Back' }).click();
  await expect(panel.getByRole('heading', { name: 'Tasks' })).toBeVisible();
});
