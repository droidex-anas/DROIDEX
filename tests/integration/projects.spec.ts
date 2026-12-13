import { expect, test, type Page } from '@playwright/test';
import type { ClientCommand, ProjectView, ServerEvent } from '@droidex/protocol';
import { session } from '../fixtures/automationFixtures';

const PROJECT: ProjectView = {
  id: 'parser',
  name: 'Parser rewrite',
  goal: 'Rewrite the parser',
  cwd: '/repo',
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
        },
      ],
    },
  ],
  waiting: [],
  createdAt: 1,
  updatedAt: 1,
};

/* A bridge that answers the Project commands from an in-memory folder. A
   write must start from the file's current version, as the sidecar's does.
   Replies to the held command types wait until the test releases them. */
async function openProject(page: Page) {
  const files = new Map([
    ['TEAM.md', { content: 'Ours', version: 'v1' }],
    [
      'tasks/T1/workers/W1/HANDOFF.md',
      { content: 'The parser handles nested blocks.', version: 'h1' },
    ],
  ]);
  const writes: { content: string; baseVersion?: string }[] = [];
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
              ],
              earlierSessionsByCwd: {},
            });
            return;
          case 'projects.list':
            send({ type: 'projects.snapshot', projects: [PROJECT] });
            return;
          case 'project.plan.read':
            send({
              type: 'project.plan.result',
              requestId: command.requestId,
              ok: true,
              plan: {
                goal: PROJECT.goal,
                tasks: ['T1', 'T2'].map((id, order) => ({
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
          case 'project.files.list':
            send({
              type: 'project.files.result',
              requestId: command.requestId,
              ok: true,
              files: [...files].map(([path, file]) => ({
                path,
                version: file.version,
                updatedAt: 1,
              })),
            });
            return;
          case 'project.file.read':
          case 'project.file.write': {
            const file = files.get(command.path);
            if (!file) throw new Error(`No ${command.path} in the test folder`);
            if (command.type === 'project.file.write') {
              writes.push({ content: command.content, baseVersion: command.baseVersion });
              if (command.baseVersion !== file.version) {
                send({
                  type: 'project.file.result',
                  requestId: command.requestId,
                  ok: false,
                  error: `${command.path} changed since you opened it.`,
                });
                return;
              }
              file.content = command.content;
              file.version = `${file.version}+`;
            }
            reply({
              type: 'project.file.result',
              requestId: command.requestId,
              ok: true,
              path: command.path,
              ...file,
            });
            return;
          }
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
  await page.getByTestId('sidebar-project').filter({ hasText: PROJECT.name }).click();
  await expect(page.getByTestId('project-view')).toBeVisible();
  return {
    files,
    writes,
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

test('an edit refused for a newer file starts again from the reloaded version', async ({
  page,
}) => {
  const bridge = await openProject(page);
  const panel = page.getByTestId('project-panel');
  await panel.getByRole('tab', { name: 'Files' }).click();
  await panel.getByRole('button', { name: 'TEAM.md' }).click();
  await panel.getByRole('button', { name: 'Edit' }).click();
  await panel.getByRole('textbox').fill('Mine');
  bridge.files.set('TEAM.md', { content: 'Theirs', version: 'v2' });
  await panel.getByRole('button', { name: 'Save' }).click();
  await expect(panel.getByRole('alert')).toContainText('TEAM.md changed since you opened it.');

  bridge.hold('project.file.read');
  await panel.getByRole('button', { name: 'Reload' }).click();
  await expect(panel.getByText('Opening TEAM.md…')).toBeVisible();
  await expect(panel.getByRole('button', { name: 'Edit' })).toHaveCount(0);
  bridge.release();
  await expect(panel.getByText('Theirs')).toBeVisible();
  await expect(panel.getByRole('textbox')).toHaveCount(0);
  await panel.getByRole('button', { name: 'Edit' }).click();
  await expect(panel.getByRole('textbox')).toHaveValue('Theirs');
  await panel.getByRole('textbox').fill('Theirs and mine');
  await panel.getByRole('button', { name: 'Save' }).click();
  await expect(panel.getByText('Theirs and mine')).toBeVisible();
  expect(bridge.writes).toEqual([
    { content: 'Mine', baseVersion: 'v1' },
    { content: 'Theirs and mine', baseVersion: 'v2' },
  ]);
});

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

test("a finished worker's handoff opens in the Files tab", async ({ page }) => {
  await openProject(page);
  const panel = page.getByTestId('project-panel');
  await panel.getByRole('tab', { name: 'Workers' }).click();
  await panel.getByTestId('project-worker').filter({ hasText: 'T1' }).click();
  const detail = panel.getByTestId('project-worker-detail');
  await expect(detail).toContainText('W1 is done');
  await expect(detail.getByRole('textbox', { name: 'Prompt' })).toHaveCount(0);
  await panel.getByRole('button', { name: 'tasks/T1/workers/W1/HANDOFF.md' }).click();
  await expect(panel.getByText('The parser handles nested blocks.')).toBeVisible();
  await panel.getByRole('button', { name: 'Back to files' }).click();
  await expect(panel.getByRole('tab', { name: 'Files' })).toHaveAttribute('aria-selected', 'true');
});

test('a task with several workers lists each under it and opens the one picked', async ({
  page,
}) => {
  await openProject(page);
  const panel = page.getByTestId('project-panel');
  await expect(panel).toContainText('Verified: Nested blocks parse');
  await expect(panel).toContainText('2 workers, 2 active');

  await panel.getByRole('tab', { name: 'Workers' }).click();
  const task = panel.getByTestId('project-task-workers');
  await expect(task).toContainText('T2');
  const workers = task.getByTestId('project-worker');
  await expect(workers).toHaveCount(2);
  const builder = workers.filter({ hasText: 'builder' });
  const reviewer = workers.filter({ hasText: 'reviewer' });
  await expect(builder).toContainText('W2');
  await expect(builder).toContainText('#7');
  await expect(reviewer).toContainText('W3');
  await expect(reviewer).toContainText('Shared with W2');

  await reviewer.click();
  const detail = panel.getByTestId('project-worker-detail');
  await expect(detail).toContainText('W3 · reviewer');
  await expect(detail).toContainText('Shared with W2');
  await expect(detail.getByRole('textbox', { name: 'Prompt' })).toContainText(
    'Message W3, the T2 reviewer',
  );
});

test('the delete confirmation takes focus and gives it back to Delete', async ({ page }) => {
  await openProject(page);
  await page.getByRole('button', { name: 'Project settings' }).click();
  const deleteButton = page.getByRole('button', { name: 'Delete', exact: true });
  await deleteButton.click();
  await expect(page.getByRole('button', { name: 'Cancel', exact: true })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(deleteButton).toBeFocused();
});

for (const scenario of [
  { detail: '', text: 'Run a shell command', allows: false },
  { detail: 'npm test', text: 'npm test', allows: true },
]) {
  test(`a worker's request ${scenario.allows ? 'with' : 'without'} details ${
    scenario.allows ? 'can' : 'cannot'
  } be allowed from the strip`, async ({ page }) => {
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
    const strip = page.getByTestId('project-waiting');
    await expect(strip.getByText(scenario.text, { exact: true })).toBeVisible();
    await expect(strip.getByRole('button', { name: 'Review' })).toBeVisible();
    await expect(strip.getByRole('button', { name: 'Allow once' })).toHaveCount(
      scenario.allows ? 1 : 0,
    );
  });
}

test('a gated worker prompt shows once, as Deny and Approve with no reply', async ({ page }) => {
  const bridge = await openProject(page);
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
  const strip = page.getByTestId('project-waiting');
  await expect(strip.getByText('deploy: vercel --prod', { exact: true })).toBeVisible();
  await expect(strip).toContainText('Approval · T2 · W2');
  await expect(strip.getByText('vercel --prod', { exact: true })).toHaveCount(0);
  await expect(strip.getByRole('button', { name: 'Allow once' })).toHaveCount(0);
  await expect(strip.getByRole('button', { name: /Reply/ })).toHaveCount(0);
  await expect(strip.getByRole('textbox')).toHaveCount(0);
  await expect(strip.getByRole('button', { name: 'Deny' })).toBeVisible();
  await strip.getByRole('button', { name: 'Approve' }).click();
  await expect.poll(() => bridge.answers).toEqual([{ waitingId: 'gate-1', answer: 'Approve' }]);
  await strip.getByRole('button', { name: 'Review' }).click();
  await expect(page.getByTestId('project-worker-detail')).toContainText('W2 · builder');
});
