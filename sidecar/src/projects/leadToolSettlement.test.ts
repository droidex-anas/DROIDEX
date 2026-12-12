import assert from 'node:assert/strict';
import { join } from 'node:path';
import test from 'node:test';

import { deferred } from '../testing/deferred.js';
import { end, plan, project, start, tasks } from '../testing/leadToolFixture.js';
import { ProjectFolder } from './projectFolder.js';
import { createProjectMcpServer } from './projectMcpServer.js';
import { ProjectStore } from './projectStore.js';
import type { ProjectTask } from './types.js';

test('archive during a start prevents binding and deletion invalidates the existing tool set', async (t) => {
  const { service, id, port, call, server } = await project(t);
  await call('update_plan', plan);
  port.harness = async () => {
    await service.archive(id, true);
    return { available: true, models: ['test'], defaultModel: 'test', overLimit: false };
  };
  await call('start_agent', start, /^This Project was archived. Nothing was changed.$/);
  assert.equal(service.read(id).tasks[0].state, 'planned');
  assert.ok(!(await service.files(id)).some(({ path }) => path.endsWith('BRIEF.md')));
  await service.delete(id);
  for (const { name } of server.tools)
    await call(name, {}, /^This Project was deleted. Nothing was changed.$/);
});

test('a conflicting workspace or an edited brief prevents binding a new session', async (t) => {
  const { service, id, read, call, port } = await project(t);
  await call('update_plan', plan);
  await call('start_agent', start);
  const first = await read('tasks/T1/BRIEF.md');
  const occupied = port.worker('T1');
  assert.ok(occupied);
  port.startWorker = async (_, bind) => {
    const assignment = {
      appSessionId: 'other',
      worktree: occupied.worktree,
      branch: 'another',
      ports: null,
    };
    await bind(assignment);
    return assignment;
  };
  await call('start_agent', { ...start, task: 'T2' }, /already uses this worktree/);
  assert.equal(service.read(id).tasks[1].state, 'planned');
  await call('interrupt_agent', { task: 'T1', mode: 'end', reason: 'Edit brief' });
  const edit = first.content.replace('Implement the change', 'Revise notes');
  port.startWorker = async (_, bind) => {
    await service.writeFile(id, 'tasks/T1/BRIEF.md', edit, first.version);
    const assignment = {
      appSessionId: 'replacement',
      worktree: occupied.worktree,
      branch: occupied.branch,
      ports: null,
    };
    await bind(assignment);
    return assignment;
  };
  await call('start_agent', start, /BRIEF.md changed/);
  assert.equal((await read('tasks/T1/BRIEF.md')).content, edit);
  assert.equal(service.read(id).tasks[0].state, 'paused');
});

const briefPath = 'tasks/T1/BRIEF.md';

test('cancelled admission withdraws the binding and brief and allows a retry', async (t) => {
  const { service, id, call, port, open } = await project(t);
  await call('update_plan', plan);
  const launch = port.startWorker;
  port.startWorker = (input, bind) =>
    launch(input, async (assignment) => {
      await bind(assignment);
      await service.rename(id, 'Renamed');
      throw new Error('Admission cancelled');
    });
  await call('start_agent', start, /Admission cancelled/);
  const saved = (await open()).read(id);
  assert.equal(saved.name, 'Renamed');
  assert.deepEqual(saved.tasks[0], { id: 'T1', state: 'planned' });
  assert.ok(!(await service.files(id)).some(({ path }) => path === briefPath));
  port.startWorker = launch;
  await call('start_agent', start);
});

test('a failed restart restores the paused worker and only its own brief edit', async (t) => {
  const { service, id, call, port, read } = await project(t);
  await call('update_plan', plan);
  await call('start_agent', start);
  await call('interrupt_agent', end);
  const previous = await read(briefPath);
  const launch = port.startWorker;
  const restart = { ...start, task_text: 'Try again' };
  port.startWorker = (input, bind) =>
    launch(input, async (assignment) => {
      await bind(assignment);
      throw new Error('Admission cancelled');
    });
  await call('start_agent', restart, /Admission cancelled/);
  assert.deepEqual(await read(briefPath), previous);
  const edited = previous.content.replace(start.task_text, 'Edited');
  port.startWorker = (input, bind) =>
    launch(input, async (assignment) => {
      await bind(assignment);
      await service.writeFile(id, briefPath, edited, (await read(briefPath)).version);
      throw new Error('Admission cancelled');
    });
  await call('start_agent', restart, /Admission cancelled/);
  assert.equal((await read(briefPath)).content, edited);
  assert.equal(service.read(id).tasks[0].state, 'paused');
});

test('a record failure during binding leaves no brief', async (t) => {
  const { service, id, call } = await project(t);
  await call('update_plan', plan);
  t.mock.method(ProjectStore.prototype, 'save', async () => {
    throw new Error('Disk full');
  });
  await call('start_agent', start, /Disk full/);
  assert.ok(!(await service.files(id)).some(({ path }) => path === briefPath));
});

for (const blockedWrite of ['record', 'brief']) {
  test(`a refused restart with a failed ${blockedWrite} withdrawal is withdrawn once the runtime confirms the refusal`, async (t) => {
    const { id, read, call, port, workers, open, service } = await project(t);
    await call('update_plan', plan);
    await call('start_agent', start);
    await call('interrupt_agent', end);
    const prior = service.read(id).tasks[0];
    const previous = await read(briefPath);
    const worker = workers.get('T1');
    assert.ok(worker);
    const { worktree, branch, ports } = worker;
    let recoverStorage = () => {};
    port.startWorker = async (_, bind) => {
      await bind({ worktree, branch, ports: ports ?? null, appSessionId: 'refused-start' });
      const diskFull = async () => {
        throw new Error('Disk full');
      };
      const failedWrite =
        blockedWrite === 'record'
          ? t.mock.method(ProjectStore.prototype, 'save', diskFull)
          : t.mock.method(ProjectFolder.prototype, 'restore', diskFull);
      recoverStorage = () => failedWrite.mock.restore();
      return null;
    };
    await call(
      'start_agent',
      { ...start, task_text: 'Retry with a different brief' },
      /could not be withdrawn.*Disk full/,
    );
    assert.deepEqual(service.read(id).tasks[0], {
      id: 'T1',
      state: 'working',
      workerAppSessionId: 'refused-start',
    });
    await call('interrupt_agent', end, /still starting/);
    const refused = () => 'refused' as const;
    await assert.rejects((await open()).reconcileStarts(refused), /Disk full/);
    recoverStorage();
    await service.rename(id, 'Newer name');
    let expected = previous.content;
    if (blockedWrite === 'brief') {
      const pending = await read(briefPath);
      assert.match(pending.content, /Retry with a different brief/);
      expected = pending.content.replace('Retry with a different brief', 'Newer edit');
      await service.writeFile(id, briefPath, expected, pending.version);
    } else {
      assert.deepEqual(await read(briefPath), previous);
    }
    const reopened = await open();
    assert.equal(reopened.read(id).tasks[0].workerAppSessionId, 'refused-start');
    await reopened.reconcileStarts(refused);
    assert.equal(reopened.read(id).name, 'Newer name');
    assert.deepEqual(reopened.read(id).tasks[0], prior);
    assert.equal((await reopened.readFile(id, briefPath)).content, expected);
    assert.deepEqual((await open()).read(id).tasks[0], prior);
  });
}

test('a failed confirmation keeps the accepted worker and its brief until settlement is retried', async (t) => {
  const { id, read, call, port, workers, service } = await project(t);
  await call('update_plan', plan);
  const launch = port.startWorker;
  let recoverStorage = () => {};
  port.startWorker = async (input, bind) => {
    const assignment = await launch(input, bind);
    const failedSave = t.mock.method(ProjectStore.prototype, 'save', async () => {
      throw new Error('Disk full');
    });
    recoverStorage = () => failedSave.mock.restore();
    return assignment;
  };
  await call('start_agent', start, /was accepted.*Disk full/);
  const brief = await read(briefPath);
  assert.equal(workers.get('T1')?.activity, 'idle');
  assert.equal(service.read(id).tasks[0].state, 'working');
  recoverStorage();
  await call('start_agent', { ...start, task_text: 'Do not launch this' }, /already has a worker/);
  assert.deepEqual(await read(briefPath), brief);
  await call('interrupt_agent', end);
  assert.equal(service.read(id).tasks[0].state, 'paused');
});

test('a start left unconfirmed by a stopped run keeps its slot until the runtime proves acceptance', async (t) => {
  const { id, read, call, port, open } = await project(t);
  await call('update_plan', plan);
  const launch = port.startWorker;
  port.startWorker = async (input, bind) => {
    const assignment = await launch(input, bind);
    t.mock.method(ProjectStore.prototype, 'save', async () => {
      throw new Error('Disk full');
    });
    return assignment;
  };
  await call('start_agent', start, /was accepted.*Disk full/);
  t.mock.restoreAll();
  const brief = await read(briefPath);

  const reopened = await open();
  await reopened.reconcileStarts(() => 'unknown');
  await reopened.reconcileStarts(() => 'unknown');
  const held = reopened.leadRecord(id);
  assert.equal(held.tasks[0].state, 'working');
  assert.ok(reopened.isInterruptedStart(held.tasks[0]));
  assert.deepEqual(
    held.waiting.map(({ kind, taskId }) => ({ kind, taskId })),
    [{ kind: 'failure', taskId: 'T1' }],
  );
  await assert.rejects(
    reopened.retryWorkerStartSettlement(id, 'T1', () => {}),
    /cannot tell whether the worker began/,
  );
  assert.deepEqual(await reopened.readFile(id, briefPath), brief);

  await reopened.reconcileStarts(() => 'accepted');
  const settled = reopened.leadRecord(id);
  assert.equal(settled.tasks[0].pendingStart, undefined);
  assert.equal(settled.tasks[0].state, 'working');
  assert.deepEqual(settled.waiting, []);
});

test('a worker that could not be stopped after a failed start keeps its slot and brief', async (t) => {
  const { id, read, call, port, service } = await project(t);
  await call('update_plan', plan);
  const launch = port.startWorker;
  port.startWorker = async (input, bind) => {
    await launch(input, bind);
    return 'unknown';
  };
  await call('start_agent', start, /could not be stopped/);
  const brief = await read(briefPath);
  const held = service.leadRecord(id);
  assert.equal(held.tasks[0].state, 'working');
  assert.ok(service.isInterruptedStart(held.tasks[0]));
  assert.deepEqual(
    held.waiting.map(({ kind, taskId }) => ({ kind, taskId })),
    [{ kind: 'failure', taskId: 'T1' }],
  );
  port.startWorker = launch;
  await assert.rejects(
    service.retryWorkerStartSettlement(id, 'T1', () => {}),
    /could not be stopped/,
  );
  assert.deepEqual(await read(briefPath), brief);

  await call('interrupt_agent', end);
  const ended = service.leadRecord(id);
  assert.equal(ended.tasks[0].state, 'paused');
  assert.equal(ended.tasks[0].pendingStart, undefined);
  assert.deepEqual(ended.waiting, []);
  assert.deepEqual(await read(briefPath), brief);
  await call('start_agent', { ...start, task_text: 'Pick it up again' });
});
test("a queued restart left unconfirmed is not confirmed by the last worker's session", async (t) => {
  const { id, read, call, port, open } = await project(t);
  await call('update_plan', plan);
  for (const task of ['T1', 'T2', 'T3']) await call('start_agent', { ...start, task });
  await call('interrupt_agent', end);
  await call('start_agent', { ...start, task: 'T4' });
  const brief = await read(briefPath);
  const launch = port.startWorker;
  port.startWorker = async (input, bind) => {
    const assignment = await launch(input, bind);
    t.mock.method(ProjectStore.prototype, 'save', async () => {
      throw new Error('Disk full');
    });
    return assignment;
  };
  await call('start_agent', { ...start, task_text: 'Pick it up again' }, /was accepted.*Disk full/);
  t.mock.restoreAll();

  const reopened = await open();
  // The retained session ran the last brief, so it reads as accepted to the runtime.
  await reopened.reconcileStarts(() => 'accepted');
  const task = reopened.leadRecord(id).tasks[0];
  assert.equal(task.state, 'paused');
  assert.equal(task.pendingStart, undefined);
  assert.deepEqual(await reopened.readFile(id, briefPath), brief);
});
test('a replacement lead can restart a task only after the first start settles', async (t) => {
  const { service, id, call, port, read, pullRequests, root } = await project(t);
  await call('update_plan', plan);
  const replacement = createProjectMcpServer(
    { projectId: id, role: 'lead' },
    service,
    { ...port },
    pullRequests,
  );
  const retry = replacement.tools.find((tool) => tool.name === 'start_agent');
  assert.ok(retry);
  let attempt: ProjectTask | undefined;
  port.startWorker = async (_, bind) => {
    await bind({
      appSessionId: 'worker-T1',
      worktree: join(root, 'T1'),
      branch: 'projects/T1',
      ports: null,
    });
    attempt = service.leadRecord(id).tasks[0];
    await assert.rejects(service.releaseWorker(id, 'T1', 'paused', attempt), /still starting/);
    const refused = await retry.handler(start);
    assert.ok(typeof refused !== 'string' && refused.isError);
    assert.deepEqual(refused.content, [{ type: 'text', text: 'T1 is still starting.' }]);
    return undefined;
  };
  await call('start_agent', start, /not admitted/);
  assert.deepEqual(service.read(id).tasks[0], { id: 'T1', state: 'planned' });
  await assert.rejects(read(briefPath), /does not exist/);
  const admitted = await retry.handler({ ...start, task_text: 'Replacement' });
  assert.ok(attempt && typeof admitted !== 'string' && !admitted.isError);
  await service.releaseWorker(id, 'T1', 'paused', attempt);
  assert.equal(service.read(id).tasks[0].state, 'working');
  assert.match((await read(briefPath)).content, /Replacement/);
});

test('ending a bound start from a replacement lead cannot let a fourth worker run', async (t) => {
  const { service, id, call, port, workers, pullRequests } = await project(t);
  await call('update_plan', plan);
  const bound = deferred();
  const resume = deferred();
  const launch = port.startWorker;
  port.startWorker = (input, bind) =>
    launch(input, async (assignment) => {
      const brief = await bind(assignment);
      bound.resolve();
      await resume.promise;
      return brief;
    });
  const first = call('start_agent', start);
  await Promise.race([bound.promise, first]);
  try {
    const replacement = createProjectMcpServer(
      { projectId: id, role: 'lead' },
      service,
      { ...port, startWorker: launch },
      pullRequests,
    );
    port.isCurrent = () => false;
    const stop = replacement.tools.find((tool) => tool.name === 'interrupt_agent');
    const next = replacement.tools.find((tool) => tool.name === 'start_agent');
    assert.ok(stop && next);
    const refused = await stop.handler(end);
    assert.ok(typeof refused !== 'string' && refused.isError);
    assert.deepEqual(refused.content, [{ type: 'text', text: 'T1 is still starting.' }]);
    for (const task of ['T2', 'T3', 'T4']) {
      const result = await next.handler({ ...start, task });
      assert.ok(typeof result !== 'string' && !result.isError);
    }
    resume.resolve();
    await first;
    assert.deepEqual(
      [...workers].filter(([, worker]) => worker.activity !== 'stopped').map(([task]) => task),
      ['T2', 'T3', 'T1'],
    );
    assert.equal(service.read(id).tasks[3].state, 'queued');
  } finally {
    resume.resolve();
    await first;
  }
});

test('a refused queue admission withdraws its brief', async (t) => {
  const { service, id, call, port } = await project(t);
  await call('update_plan', plan);
  for (const { id } of tasks.slice(0, 3)) await call('start_agent', { ...start, task: id });
  const launch = port.startWorker;
  port.startWorker = async (input, bind) => {
    await launch(input, bind);
    return null;
  };
  await call('start_agent', { ...start, task: 'T4' }, /not admitted/);
  assert.ok(!(await service.files(id)).some(({ path }) => path === 'tasks/T4/BRIEF.md'));
  assert.deepEqual(service.leadRecord(id).tasks[3], { id: 'T4', state: 'planned' });
});

test('a stop settles the ended assignment across a rename', async (t) => {
  const { service, id, call, port, open } = await project(t);
  await call('update_plan', plan);
  await call('start_agent', start);
  port.interruptWorker = async () => {
    await service.rename(id, 'Renamed');
  };
  await call('interrupt_agent', end);
  const saved = (await open()).read(id);
  assert.equal(saved.name, 'Renamed');
  assert.equal(saved.tasks[0].state, 'paused');
});

test('a lead replaced while its worker stops releases nothing', async (t) => {
  const { service, id, call, port } = await project(t);
  await call('update_plan', plan);
  await call('start_agent', start);
  port.interruptWorker = async () => {
    port.isCurrent = () => false;
  };
  await call('interrupt_agent', end, /no longer active/);
  assert.equal(service.read(id).tasks[0].state, 'working');
});

test('a lead replaced while its worker end waits to save releases nothing', async (t) => {
  const { service, id, call, port } = await project(t);
  await call('update_plan', plan);
  await call('start_agent', start);
  const release = service.releaseWorker.bind(service);
  t.mock.method(service, 'releaseWorker', (...args: Parameters<typeof release>) => {
    const queued = release(...args);
    port.isCurrent = () => false;
    return queued;
  });
  await call('interrupt_agent', end, /no longer active/);
  assert.equal(service.read(id).tasks[0].state, 'working');
});

test('retrying an end after a failed save lets the lead restart the stopped worker', async (t) => {
  const { service, id, call, port, workers } = await project(t);
  await call('update_plan', plan);
  await call('start_agent', start);
  port.interruptWorker = async () => {
    if (!workers.delete('T1')) throw new Error('Worker already closed');
  };
  const failure = t.mock.method(ProjectStore.prototype, 'save', async () => {
    throw new Error('Disk full');
  });
  await call('interrupt_agent', end, /Disk full/);
  failure.mock.restore();
  assert.match(await call('interrupt_agent', end), /already stopped/);
  assert.equal(service.read(id).tasks[0].state, 'paused');
  await call('start_agent', start);
  assert.equal(service.read(id).tasks[0].state, 'working');
});
