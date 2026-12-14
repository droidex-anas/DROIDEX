import { expect, test, type Page } from '@playwright/test';
import type {
  ArtifactRecord,
  ClientCommand,
  ProjectView,
  ServerEvent,
  SessionSummary,
  TranscriptEvent,
} from '@droidex/protocol';
import { session } from '../fixtures/automationFixtures';

const PROJECT: ProjectView = {
  id: 'parser',
  name: 'Parser rewrite',
  goal: 'Rewrite the parser',
  cwd: '/repo',
  folder: '/projects/parser',
  lead: { provider: 'droid' },
  tasks: [
    {
      id: 'T1',
      state: 'done',
      resolvedSummary: 'Nested blocks parse',
      workers: [
        { id: 'W1', label: 'builder', harness: 'droid', appSessionId: 'worker-1', state: 'done' },
      ],
    },
    {
      id: 'T2',
      state: 'working',
      workers: [
        {
          id: 'W2',
          label: 'builder',
          harness: 'droid',
          appSessionId: 'worker-2',
          state: 'working',
          pullRequestUrl: 'https://github.com/o/r/pull/7',
        },
        {
          id: 'W3',
          label: 'reviewer',
          harness: 'claude',
          appSessionId: 'worker-3',
          state: 'working',
          sharedWorktreeFrom: 'W2',
          pullRequestUrl: 'https://github.com/o/r/pull/7',
        },
      ],
    },
  ],
  waiting: [],
  createdAt: 1,
  updatedAt: 1,
};

/* A bridge that answers the Project commands from an in-memory folder.
   Replies to the held command types wait until the test releases them. */
async function openProject(
  page: Page,
  {
    project = PROJECT,
    lead,
    artifacts = [],
  }: {
    project?: ProjectView;
    lead?: { session: SessionSummary; transcript: TranscriptEvent[] };
    artifacts?: ArtifactRecord[];
  } = {},
) {
  const files = new Map([
    [
      'tasks/T1/workers/W1/HANDOFF.md',
      { content: 'The parser handles nested blocks.', version: 'h1' },
    ],
  ]);
  const messages: string[] = [];
  const answers: { waitingId: string; answer: string }[] = [];
  const holding = new Set<ClientCommand['type']>();
  const held: (() => void)[] = [];
  let emit: ((event: ServerEvent) => void) | undefined;

  await page.routeWebSocket(
    (url) => url.searchParams.has('bridgeProtocol'),
    (socket) => {
      let seq = 0;
      const send = (event: ServerEvent) => {
        seq++;
        socket.send(
          JSON.stringify({
            type: 'events.batch',
            generation: 'projects-test',
            firstSeq: seq,
            lastSeq: seq,
            events: [{ seq, event }],
          }),
        );
      };
      emit = send;
      socket.onMessage((message) => {
        if (typeof message !== 'string') return;
        const command = JSON.parse(message) as ClientCommand;
        const reply = (event: ServerEvent) => {
          if (holding.has(command.type)) held.push(() => send(event));
          else send(event);
        };
        switch (command.type) {
          case 'connect':
            send({ type: 'connection', status: 'connected' });
            return;
          case 'sessions.list':
            send({
              type: 'sessions.list',
              sessions: [
                {
                  ...session,
                  appSessionId: 'worker-3',
                  provider: 'claude',
                  projectTools: 'worker-3',
                  title: 'Review the parser',
                },
                ...(lead ? [lead.session] : []),
              ],
              earlierSessionsByCwd: {},
            });
            return;
          case 'projects.list':
            send({ type: 'projects.snapshot', projects: [project] });
            return;
          case 'project.plan.read':
            send({
              type: 'project.plan.result',
              requestId: command.requestId,
              ok: true,
              plan: {
                goal: PROJECT.goal,
                tasks: ['T1', 'T2', 'T3'].map((id, order) => ({
                  id,
                  title: `Parser step ${String(order + 1)}`,
                  owner: 'worker',
                  harness: 'droid',
                  order,
                  doneWhen: 'Tests pass',
                  assumptions: [],
                })),
              },
            });
            return;
          case 'project.file.read': {
            const file = files.get(command.path);
            if (!file) throw new Error(`No ${command.path} in the test folder`);
            reply({
              type: 'project.file.result',
              requestId: command.requestId,
              ok: true,
              path: command.path,
              ...file,
            });
            return;
          }
          case 'session.loadHistory':
            if (lead && command.appSessionId === lead.session.appSessionId)
              send({
                type: 'session.history',
                appSessionId: command.appSessionId,
                progress: [],
                transcripts: lead.transcript,
              });
            return;
          case 'library.artifact.search':
            send({
              type: 'library.artifact.search.result',
              requestId: command.requestId,
              artifacts,
            });
            return;
          case 'project.message':
            messages.push(command.text);
            reply({ type: 'project.result', requestId: command.requestId, ok: true });
            return;
          case 'project.answer':
            answers.push({ waitingId: command.waitingId, answer: command.answer });
            reply({ type: 'project.result', requestId: command.requestId, ok: true });
            return;
          default:
            return;
        }
      });
    },
  );
  await page.goto(process.env.DROIDEX_TEST_URL || '/');
  await page.getByTestId('sidebar-project').filter({ hasText: project.name }).click();
  await expect(page.getByTestId('project-view')).toBeVisible();
  return {
    messages,
    answers,
    hold: (type: ClientCommand['type']) => {
      holding.add(type);
    },
    release: () => {
      holding.clear();
      held.splice(0).forEach((reply) => {
        reply();
      });
    },
    emit: (event: ServerEvent) => {
      if (!emit) throw new Error('The Projects test bridge is not connected');
      emit(event);
    },
  };
}

function gateWaiting(bridge: Awaited<ReturnType<typeof openProject>>) {
  bridge.emit({
    type: 'approval.requested',
    request: {
      appSessionId: 'worker-2',
      requestId: 'deploy-1',
      kind: 'exec',
      title: 'Run a shell command',
      detail: 'vercel --prod',
      canAlwaysAllow: false,
      raw: null,
    },
  });
  bridge.emit({
    type: 'projects.snapshot',
    projects: [
      {
        ...PROJECT,
        waiting: [
          {
            id: 'gate-1',
            kind: 'gate',
            taskId: 'T2',
            workerId: 'W2',
            text: 'deploy: vercel --prod',
            options: ['Approve', 'Deny'],
            requestId: 'deploy-1',
            createdAt: 2,
          },
        ],
      },
    ],
  });
}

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
  await panel.getByRole('button', { name: /^Done · 1/ }).click();
  await panel.getByRole('button', { name: 'Open T1, Parser step 1' }).click();
  await expect(panel.getByRole('heading', { name: 'T1 · Parser step 1' })).toBeVisible();
  const detail = panel.getByTestId('project-worker-detail');
  await expect(detail).toContainText('W1 · builder');
  await expect(detail.getByRole('textbox', { name: 'Prompt' })).toHaveCount(0);
  await detail.getByRole('button', { name: 'Handoff' }).click();
  await expect(panel.getByRole('heading', { name: 'T1 handoff' })).toBeVisible();
  await expect(panel.getByTestId('project-handoff')).toContainText(
    'The parser handles nested blocks.',
  );
  await panel.getByRole('button', { name: 'Back' }).click();
  await expect(detail).toBeVisible();
  await panel.getByRole('button', { name: 'Back' }).click();
  await expect(panel.getByRole('heading', { name: 'Tasks' })).toBeFocused();
  await expect(panel.getByRole('button', { name: /^Done · 1/ })).toHaveAttribute(
    'aria-expanded',
    'true',
  );
});

test('a task with several workers lists each under it and opens the one picked', async ({
  page,
}) => {
  const bridge = await openProject(page);
  await expect(page.getByRole('heading', { level: 1 })).toContainText('1 of 2 done');
  await expect(page.getByTestId('sidebar-project-waiting')).toHaveCount(0);
  const panel = page.getByTestId('project-panel');
  await expect(panel.getByRole('tab')).toHaveCount(0);
  await expect(panel.getByRole('button', { name: /^Done · 1/ })).toBeVisible();
  await expect(panel.getByRole('button', { name: 'Open pull request #7' })).toHaveCount(1);

  const task = panel.getByRole('list', { name: 'T2 workers' });
  const workers = task.getByTestId('project-worker');
  await expect(workers).toHaveCount(2);
  await expect(workers.filter({ hasText: 'builder' })).toContainText('W2');
  const reviewer = workers.filter({ hasText: 'reviewer' });
  await expect(reviewer).toContainText('W3');

  await reviewer.click();
  const detail = panel.getByTestId('project-worker-detail');
  await expect(detail).toContainText('W3 · reviewer');
  await expect(detail).toContainText('Shared with W2');
  await expect(detail.getByRole('textbox', { name: 'Prompt' })).toContainText(
    'Message W3, the T2 reviewer',
  );
  // A working worker's open PR takes Auto-fix PR in place of the plain link.
  await expect(detail.getByRole('button', { name: 'PR #7, Auto-fix PR: Off' })).toBeVisible();
  await expect(detail.getByRole('button', { name: 'Open pull request #7' })).toHaveCount(0);
  // The PR itself stays one step away, inside Auto-fix PR's popover.
  await detail.getByRole('button', { name: 'PR #7, Auto-fix PR: Off' }).click();
  const openPr = page
    .getByRole('dialog', { name: 'Auto-fix PR' })
    .getByRole('button', { name: 'Open PR' });
  await expect(openPr).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(openPr).toHaveCount(0);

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

  // Once the watch reads the PR merged, the header only links out.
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
  await expect(detail.getByRole('button', { name: /Auto-fix PR/ })).toHaveCount(0);
  await expect(page.getByTestId('sidebar-project-watching')).toHaveCount(0);
});

test("a lead question about a paused task keeps that task's workers openable from Needs you", async ({
  page,
}) => {
  const project: ProjectView = {
    ...PROJECT,
    tasks: [
      ...PROJECT.tasks,
      {
        id: 'T3',
        state: 'paused',
        workers: [
          {
            id: 'W4',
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
  bridge.emit({
    type: 'projects.snapshot',
    projects: [
      {
        ...project,
        waiting: [
          {
            id: 'q-1',
            kind: 'question',
            taskId: 'T3',
            text: 'Should the old tokenizer stay behind a flag?',
            options: [],
            createdAt: 2,
          },
        ],
      },
    ],
  });
  const panel = page.getByTestId('project-panel');
  const needsYou = panel.getByTestId('project-needs-you');
  await expect(needsYou).toContainText('Should the old tokenizer stay behind a flag?');
  // Listed once: under Needs you, not again under Paused.
  await expect(panel.getByRole('region', { name: 'Paused' })).toHaveCount(0);
  const workers = needsYou.getByRole('list', { name: 'T3 workers' });
  await expect(workers.getByRole('button', { name: 'Open W4, builder' })).toBeVisible();
  await workers.getByTestId('project-worker').click();
  await expect(panel.getByTestId('project-worker-detail')).toContainText('W4 · builder');
});

test("a worker's request on a held task lists its finished sibling and outputs once", async ({
  page,
}) => {
  const worker = (id: string, state: 'waiting on you' | 'done') =>
    ({ id, label: 'builder', harness: 'droid', appSessionId: `session-${id}`, state }) as const;
  const project: ProjectView = {
    ...PROJECT,
    tasks: [
      ...PROJECT.tasks,
      {
        id: 'T3',
        state: 'waiting on you',
        workers: [worker('W4', 'waiting on you'), worker('W5', 'done')],
      },
    ],
  };
  const report: ArtifactRecord = {
    id: 'report',
    kind: 'doc',
    title: 'Tokenizer report',
    mimeType: 'text/markdown',
    ext: 'md',
    sizeBytes: 1,
    authorKind: 'agent',
    appSessionId: 'session-W5',
    projectId: project.id,
    tags: [],
    previewText: '',
    versionCount: 1,
    currentVersion: 1,
    pinned: false,
    archived: false,
    createdAt: 1,
    updatedAt: 1,
  };
  const bridge = await openProject(page, { project, artifacts: [report] });
  const ask = { kind: 'gate' as const, taskId: 'T3', workerId: 'W4', options: [], createdAt: 2 };
  bridge.emit({
    type: 'projects.snapshot',
    projects: [
      {
        ...project,
        waiting: [
          { ...ask, id: 'gate-1', text: 'deploy: vercel --prod' },
          { ...ask, id: 'gate-2', text: 'npm publish' },
        ],
      },
    ],
  });
  const panel = page.getByTestId('project-panel');
  const needsYou = panel.getByTestId('project-needs-you');
  await expect(needsYou).toContainText('npm publish');
  const workers = needsYou.getByRole('list', { name: 'T3 workers' });
  await expect(workers).toHaveCount(1);
  await expect(workers.getByTestId('project-worker')).toHaveCount(1);
  // The task's outputs stay in reach while Needs you holds it.
  const outputs = needsYou.getByRole('group', { name: 'T3 outputs' });
  await expect(outputs).toHaveCount(1);
  await expect(outputs.getByRole('button', { name: 'Tokenizer report' })).toBeVisible();
  await workers.getByTestId('project-worker').click();
  await expect(panel.getByTestId('project-worker-detail')).toContainText('W5 · builder');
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

for (const scenario of [
  { detail: '', text: 'Run a shell command', allows: false },
  { detail: 'npm test', text: 'npm test', allows: true },
]) {
  test(`a worker's request ${scenario.allows ? 'with' : 'without'} details ${
    scenario.allows ? 'can' : 'cannot'
  } be allowed from its row`, async ({ page }) => {
    const bridge = await openProject(page);
    bridge.emit({
      type: 'approval.requested',
      request: {
        appSessionId: 'worker-2',
        requestId: 'run-1',
        kind: 'exec',
        title: 'Run a shell command',
        detail: scenario.detail,
        canAlwaysAllow: false,
        raw: null,
      },
    });
    const needsYou = page.getByTestId('project-needs-you');
    await expect(needsYou).toContainText(`Approve: ${scenario.text}`);
    await expect(needsYou.getByRole('button', { name: 'Review' })).toBeVisible();
    await expect(needsYou.getByRole('button', { name: 'Allow once' })).toHaveCount(
      scenario.allows ? 1 : 0,
    );
  });
}

test('a gated worker prompt shows once, as Deny and Approve with no reply', async ({ page }) => {
  const bridge = await openProject(page);
  gateWaiting(bridge);
  await expect(page.getByTestId('sidebar-project-waiting')).toBeVisible();
  const row = page.getByTestId('project-needs-you-row');
  await expect(row).toHaveCount(1);
  await expect(row).toContainText('Approve: deploy: vercel --prod');
  await expect(row).toContainText('Parser step 2');
  await expect(row.getByText('vercel --prod', { exact: true })).toHaveCount(0);
  await expect(row.getByRole('button', { name: 'Allow once' })).toHaveCount(0);
  await expect(row.getByRole('button', { name: /Answer|Reply/ })).toHaveCount(0);
  await expect(row.getByRole('textbox')).toHaveCount(0);
  await expect(row.getByRole('button', { name: 'Deny' })).toBeVisible();
  await expect(
    page.getByRole('list', { name: 'T2 workers' }).getByTestId('project-worker'),
  ).toHaveCount(2);
  await row.getByRole('button', { name: 'Approve' }).click();
  await expect.poll(() => bridge.answers).toEqual([{ waitingId: 'gate-1', answer: 'Approve' }]);
  await row.getByRole('button', { name: 'Review' }).click();
  await expect(page.getByTestId('project-worker-detail')).toContainText('W2 · builder');
});

test('with the panel hidden, what waits shows above the composer and the bell brings it back', async ({
  page,
}) => {
  const bridge = await openProject(page);
  gateWaiting(bridge);
  await page.getByRole('button', { name: 'Hide tasks' }).click();
  await expect(page.getByTestId('project-panel')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Show tasks' })).toBeFocused();
  const strip = page.getByTestId('project-waiting');
  await expect(strip.getByText('deploy: vercel --prod', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: '1 waiting on you', exact: true }).click();
  await expect(page.getByTestId('project-needs-you-row')).toBeVisible();
  await expect(strip).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Tasks' })).toBeFocused();
});
test('a long gate is read in full before it can be approved from its row', async ({ page }) => {
  const bridge = await openProject(page);
  const text = `deploy: ${'vercel --prod --yes '.repeat(10)}`;
  bridge.emit({
    type: 'projects.snapshot',
    projects: [
      {
        ...PROJECT,
        waiting: [
          {
            id: 'gate-1',
            kind: 'gate',
            taskId: 'T2',
            workerId: 'W2',
            text,
            options: [],
            createdAt: 2,
          },
        ],
      },
    ],
  });
  const row = page.getByTestId('project-needs-you-row');
  await expect(row.getByRole('button', { name: 'Deny' })).toBeVisible();
  await expect(row.getByRole('button', { name: 'Approve' })).toHaveCount(0);
  await row.getByRole('button', { name: 'Show all' }).click();
  await row.getByRole('button', { name: 'Approve' }).click();
  await expect.poll(() => bridge.answers).toEqual([{ waitingId: 'gate-1', answer: 'Approve' }]);
});

test('an archived project shows what waits but takes no answer', async ({ page }) => {
  const bridge = await openProject(page);
  bridge.emit({
    type: 'projects.snapshot',
    projects: [
      {
        ...PROJECT,
        archivedAt: 3,
        waiting: [
          {
            id: 'q-1',
            kind: 'question',
            taskId: 'T2',
            text: 'Which tokenizer?',
            options: [],
            createdAt: 2,
          },
        ],
      },
    ],
  });
  const row = page.getByTestId('project-needs-you-row');
  await expect(row).toContainText('Which tokenizer?');
  await expect(row).toContainText('Unarchive the project to answer.');
  await expect(row.getByRole('button', { name: 'Answer' })).toHaveCount(0);
});

test('a task no worker has started shows what done means from the keyboard', async ({ page }) => {
  const bridge = await openProject(page);
  bridge.emit({
    type: 'projects.snapshot',
    projects: [
      { ...PROJECT, tasks: [...PROJECT.tasks, { id: 'T3', state: 'planned', workers: [] }] },
    ],
  });
  const details = page.getByRole('button', { name: 'Details of T3, Parser step 3' });
  await details.focus();
  await page.keyboard.press('Enter');
  await expect(details).toHaveAttribute('aria-expanded', 'true');
  await expect(page.getByTestId('project-panel').getByText('Tests pass')).toBeVisible();
  await expect(details).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(details).toHaveAttribute('aria-expanded', 'false');
  await expect(details).toBeFocused();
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

const LEAD = { ...session, appSessionId: 'lead-1', projectTools: 'lead-2' as const, cwd: '/repo' };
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

test("the lead's chip names the model its harness defaults to", async ({ page }) => {
  const bridge = await openProject(page);
  bridge.emit({ type: 'catalog.updated', catalog: 'models', items: [GLM] });
  const chip = page.getByRole('button', { name: /GLM-5\.3/ });
  await expect(chip).toHaveText('GLM-5.3');
  await expect(chip).toHaveAttribute('title', 'Lead: Droid · GLM-5.3 [Z.AI Coding Plan]');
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
  await expect(panel.getByRole('heading', { name: 'T1 handoff' })).toBeVisible();
  await expect(panel.getByTestId('project-handoff')).toContainText(
    'The parser handles nested blocks.',
  );
  // Opening what the panel already shows adds no step to go Back through.
  await chat.getByRole('button', { name: 'Open', exact: true }).click();
  await panel.getByRole('button', { name: 'Back' }).click();
  await expect(panel.getByRole('heading', { name: 'Tasks' })).toBeVisible();
});

test('with the panel hidden, a long request scrolls in its strip and the composer stays on screen', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1200, height: 600 });
  const bridge = await openProject(page);
  await page.getByRole('button', { name: 'Hide tasks' }).click();
  const gate = { id: 'gate-1', kind: 'gate' as const, taskId: 'T2', workerId: 'W2', options: [] };
  const text = `deploy: ${'vercel --prod --yes '.repeat(200)}`;
  bridge.emit({
    type: 'projects.snapshot',
    projects: [{ ...PROJECT, waiting: [{ ...gate, text, createdAt: 2 }] }],
  });
  const strip = page.getByTestId('project-waiting');
  await expect(strip.getByText(text)).toBeVisible();
  const send = await page.getByRole('button', { name: 'Send to the lead' }).boundingBox();
  expect((send?.y ?? 0) + (send?.height ?? 0)).toBeLessThanOrEqual(600);
  await strip.getByRole('button', { name: 'Approve' }).click();
  await expect.poll(() => bridge.answers).toEqual([{ waitingId: 'gate-1', answer: 'Approve' }]);
});
