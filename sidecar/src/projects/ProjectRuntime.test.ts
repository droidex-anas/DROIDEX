import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { deferred } from '../testing/deferred.js';
import { sessionSummary } from '../testing/sessionSummaryFixture.js';
import { ProjectRuntime } from './ProjectRuntime.js';
import { ProjectService } from './ProjectService.js';
import { ProjectSessions } from './sessions.js';

test('the first wake opens the lead chat with its Project tools, and later wakes reuse it', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'droidex-runtime-'));
  const opened: { autonomy: string }[] = [];
  const problems: string[] = [];
  let arrived = deferred();
  const delivered: { appSessionId: string; prompt: string }[] = [];
  const lead = sessionSummary({ appSessionId: 'lead-1', provider: 'droid' });
  const chatLaunches: ProjectSessions = new ProjectSessions({
    createAutomaticSession: async (command) => {
      opened.push(command);
      await chatLaunches.beforeFirstTurn(lead, command.clientRef ?? '');
      return true;
    },
    sessionSummary: (appSessionId) => (appSessionId === lead.appSessionId ? lead : undefined),
    isSessionLive: (appSessionId) => appSessionId === lead.appSessionId,
    isApprovalPending: () => false,
    pendingApproval: () => undefined,
    deliverScheduledMessage: (appSessionId, prompt) => {
      delivered.push({ appSessionId, prompt });
      arrived.resolve();
      return Promise.resolve({ status: 'accepted', settled: Promise.resolve() });
    },
    providerCatalog: () => Promise.resolve([]),
    steerRunningTurn: () => Promise.resolve(false),
  });
  const projects = await ProjectService.open(join(root, 'projects'), () => undefined);
  const runtime = new ProjectRuntime(
    projects,
    {
      chatLaunches,
      handle: () => Promise.resolve(),
      approveFor: () => Promise.resolve(false),
      answerQuestion: () => false,
    },
    { view: () => Promise.reject(new Error('no pull requests here')) },
    (_projectId, message) => problems.push(message),
  );
  await runtime.start();
  const { id } = await projects.create({
    name: 'Release',
    goal: 'Ship it',
    cwd: root,
    lead: { provider: 'droid' },
  });
  t.after(async () => {
    runtime.close();
    // Changes run in order, so this lands after any save the queue began.
    await projects.rename(id, 'Release');
    await rm(root, { recursive: true, force: true });
  });

  await projects.queueWake(id, { kind: 'message', text: 'Ship it' });
  await arrived.promise;
  assert.equal(opened.length, 1);
  assert.equal(opened[0]?.autonomy, 'high');
  assert.equal(projects.find(id)?.lead.appSessionId, 'lead-1');
  assert.deepEqual((await runtime.serve({ id: 'lead-1' }))?.caller, {
    projectId: id,
    role: 'lead',
  });

  arrived = deferred();
  runtime.observe({ type: 'session.updated', session: lead });
  await projects.queueWake(id, { kind: 'message', text: 'Also the changelog' });
  await arrived.promise;
  assert.equal(opened.length, 1);
  assert.deepEqual(
    delivered.map(({ appSessionId }) => appSessionId),
    ['lead-1', 'lead-1'],
  );
  assert.match(delivered[1]?.prompt ?? '', /Also the changelog/);
  assert.deepEqual(problems, []);
});
