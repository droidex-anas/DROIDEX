import assert from 'node:assert/strict';
import { join } from 'node:path';
import test from 'node:test';

import { deferred } from '../testing/deferred.js';
import { end, plan, project, start, tasks } from '../testing/leadToolFixture.js';
import { parseBrief } from './formats.js';
import { ProjectFolder } from './projectFolder.js';
import { createProjectMcpServer } from './projectMcpServer.js';
import { ProjectStore } from './projectStore.js';
import type { ProjectWorker } from './types.js';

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
  const first = await read('tasks/T1/workers/W1/BRIEF.md');
  const occupied = port.worker('W1');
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
  await call('start_agent', { ...start, task: 'T2' }, /still working in this checkout/);
  assert.equal(service.read(id).tasks[1].state, 'planned');
  await call('interrupt_agent', { task: 'T1', mode: 'end', reason: 'Edit brief' });
  const edit = first.content.replace('Implement the change', 'Revise notes');
  port.startWorker = async (_, bind) => {
    await service.writeFile(id, 'tasks/T1/workers/W1/BRIEF.md', edit, first.version);
    const assignment = {
      appSessionId: 'replacement',
      worktree: occupied.worktree,
      branch: occupied.branch,
      ports: null,
    };
    await bind(assignment);
    return assignment;
  };
  await call('start_agent', { ...start, worker: 'W1' }, /BRIEF.md changed/);
  assert.equal((await read('tasks/T1/workers/W1/BRIEF.md')).content, edit);
  assert.equal(service.read(id).tasks[0].state, 'paused');
});

const briefPath = 'tasks/T1/workers/W1/BRIEF.md';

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
  assert.deepEqual(saved.tasks[0], { id: 'T1', title: 'Build T1', state: 'planned', workers: [] });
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
  const restart = { ...start, worker: 'W1', task_text: 'Try again' };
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
    const worker = workers.get('W1');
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
      {
        ...start,
        worker: 'W1',
        title: 'Retry the build',
        task_text: 'Retry with a different brief',
      },
      /could not be withdrawn.*Disk full/,
    );
    assert.deepEqual(service.read(id).tasks[0], {
      id: 'T1',
      title: 'Build T1',
      state: 'working',
      workers: [
        {
          id: 'W1',
          title: 'Retry the build',
          label: 'builder',
          harness: 'codex',
          modelId: 'test',
          state: 'working',
          appSessionId: 'refused-start',
        },
      ],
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
    assert.equal(reopened.read(id).tasks[0].workers[0].appSessionId, 'refused-start');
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
  assert.equal(workers.get('W1')?.activity, 'idle');
  assert.equal(service.read(id).tasks[0].state, 'working');
  recoverStorage();
  await call(
    'start_agent',
    { ...start, worker: 'W1', task_text: 'Do not launch this' },
    /Only a paused or done worker can restart/,
  );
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
  assert.equal(held.tasks[0].state, 'waiting on you');
  assert.ok(reopened.isInterruptedStart(held.tasks[0].workers[0]));
  assert.deepEqual(
    held.waiting.map(({ kind, taskId }) => ({ kind, taskId })),
    [{ kind: 'failure', taskId: 'T1' }],
  );
  await assert.rejects(
    reopened.retryWorkerStartSettlement(id, 'T1', 'W1', () => {}),
    /Build T1 \(T1\/W1\) was starting, so it cannot tell whether the worker began/,
  );
  assert.deepEqual(await reopened.readFile(id, briefPath), brief);

  await reopened.reconcileStarts(() => 'accepted');
  const settled = reopened.leadRecord(id);
  assert.equal(settled.tasks[0].workers[0].pendingStart, undefined);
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
  assert.equal(held.tasks[0].state, 'waiting on you');
  assert.ok(service.isInterruptedStart(held.tasks[0].workers[0]));
  assert.deepEqual(
    held.waiting.map(({ kind, taskId }) => ({ kind, taskId })),
    [{ kind: 'failure', taskId: 'T1' }],
  );
  port.startWorker = launch;
  await assert.rejects(
    service.retryWorkerStartSettlement(id, 'T1', 'W1', () => {}),
    /could not be stopped/,
  );
  assert.deepEqual(await read(briefPath), brief);

  await call('interrupt_agent', end);
  const ended = service.leadRecord(id);
  assert.equal(ended.tasks[0].state, 'paused');
  assert.equal(ended.tasks[0].workers[0].pendingStart, undefined);
  assert.deepEqual(ended.waiting, []);
  assert.deepEqual(await read(briefPath), brief);
  await call('resolve_task', { task: 'T1', summary: 'Ready' }, /No worker has worked on T1/);
  await call('start_agent', { ...start, worker: 'W1', task_text: 'Pick it up again' });
  await call('interrupt_agent', end);
  await call('resolve_task', { task: 'T1', summary: 'Verified the work' });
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
  await call(
    'start_agent',
    { ...start, worker: 'W1', task_text: 'Pick it up again' },
    /was accepted.*Disk full/,
  );
  t.mock.restoreAll();

  const reopened = await open();
  // The retained session ran the last brief, so it reads as accepted to the runtime.
  await reopened.reconcileStarts(() => 'accepted');
  const task = reopened.leadRecord(id).tasks[0];
  assert.equal(task.state, 'paused');
  assert.equal(task.workers[0].pendingStart, undefined);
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
  let attempt: ProjectWorker | undefined;
  port.startWorker = async (_, bind) => {
    await bind({
      appSessionId: 'worker-T1',
      worktree: join(root, 'T1'),
      branch: 'projects/T1',
      ports: null,
    });
    attempt = service.leadRecord(id).tasks[0].workers[0];
    await assert.rejects(service.releaseWorker(id, 'W1', 'paused', attempt), /still starting/);
    const refused = await retry.handler(start);
    assert.ok(typeof refused !== 'string' && refused.isError);
    assert.deepEqual(refused.content, [{ type: 'text', text: 'W1 is still starting.' }]);
    return undefined;
  };
  await call('start_agent', start, /not admitted/);
  assert.deepEqual(service.read(id).tasks[0], {
    id: 'T1',
    title: 'Build T1',
    state: 'planned',
    workers: [],
  });
  await assert.rejects(read(briefPath), /does not exist/);
  const admitted = await retry.handler({ ...start, task_text: 'Replacement' });
  assert.ok(attempt && typeof admitted !== 'string' && !admitted.isError);
  await service.releaseWorker(id, 'W1', 'paused', attempt);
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
    assert.deepEqual(refused.content, [{ type: 'text', text: 'W1 is still starting.' }]);
    for (const task of ['T2', 'T3', 'T4']) {
      const result = await next.handler({ ...start, task });
      assert.ok(typeof result !== 'string' && !result.isError);
    }
    resume.resolve();
    await first;
    assert.deepEqual(
      [...workers].filter(([, worker]) => worker.activity !== 'stopped').map(([task]) => task),
      ['W2', 'W3', 'W1'],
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
  assert.deepEqual(service.leadRecord(id).tasks[3], {
    id: 'T4',
    title: 'Build T4',
    state: 'planned',
    workers: [],
  });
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
    workers.delete('W1');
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

function promotionSettings(worker: ProjectWorker) {
  assert.ok(worker.worktree && worker.branch && worker.modelId);
  return {
    workerId: worker.id,
    expectedWorker: worker,
    worktree: worker.worktree,
    branch: worker.branch,
    model: worker.modelId,
    label: worker.label,
    harness: worker.harness,
  };
}

test('queued workers keep their order without live sessions and a stop frees only the oldest place', async (t) => {
  const { call, workers, service, id, open } = await project(t);
  await call('update_plan', { ...plan, tasks: [...tasks, { ...tasks[0], id: 'T5' }] });
  for (const task of ['T1', 'T2', 'T3']) await call('start_agent', { ...start, task });
  await call('ask_user', { task: 'T1', question: 'Proceed?', options: ['Yes', 'No'] });
  assert.match(await call('start_agent', { ...start, task: 'T5' }), /"queue_position":1/);
  assert.match(await call('start_agent', { ...start, task: 'T4' }), /"queue_position":2/);
  workers.delete('W4');
  workers.delete('W5');
  const saved = (await open()).read(id);
  assert.deepEqual(
    saved.tasks.slice(3).map(({ id, state }) => ({ id, state })),
    [
      { id: 'T4', state: 'queued' },
      { id: 'T5', state: 'queued' },
    ],
  );
  await call(
    'start_agent',
    { ...start, task: 'T5', worker: 'W4' },
    /Only a paused or done worker can restart/,
  );
  const list = await call('list_agents', {});
  assert.match(list, /"running":3/);
  assert.match(list, /"task":"T4"[^}]*"state":"queued"[^}]*"queue_position":2/);
  assert.match(list, /"task":"T5"[^}]*"state":"queued"[^}]*"queue_position":1/);
  await call('interrupt_agent', end);
  assert.match(await call('list_agents', {}), /"running":2/);
  assert.deepEqual(service.readyQueuedWorkers(id), ['W4']);
  const queued = service.leadRecord(id).tasks[4].workers[0];
  const file = await service.readFile(id, 'tasks/T5/workers/W4/BRIEF.md');
  const parsed = parseBrief(file.content, 'T5');
  assert.ok(parsed.ok && queued.branch && queued.worktree && queued.modelId);
  const promotion = await service.admitWorker(id, 'T5', {
    ...promotionSettings(queued),
    appSessionId: 'new',
    brief: parsed.value,
    baseVersion: file.version,
    planVersion: (await service.readFile(id, 'PLAN.md')).version,
    checkCurrent: () => {},
  });
  await promotion.settle('accepted');
  assert.match(await call('list_agents', {}), /"task":"T4"[^}]*"queue_position":1/);
});

test('a queued reservation becomes launchable only when its bind settles', async (t) => {
  const { call, service, id, read, port } = await project(t);
  await call('update_plan', plan);
  for (const task of ['T1', 'T2', 'T3']) await call('start_agent', { ...start, task });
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
  const queued = call('start_agent', { ...start, task: 'T4' });
  await Promise.race([bound.promise, queued]);
  try {
    assert.deepEqual(await service.releaseWorker(id, 'W1', 'paused'), []);
    const file = await read('PLAN.md');
    const edit = file.content.replace(/(## T4:[\s\S]*?harness: )codex/, '$1claude');
    await assert.rejects(
      service.writeFile(id, 'PLAN.md', edit, file.version),
      /T4 has run on Codex/,
    );
    assert.deepEqual(await read('PLAN.md'), file);
    let ready: string[] | undefined;
    const unsubscribe = service.onChange(() => {
      ready = service.readyQueuedWorkers(id);
    });
    try {
      resume.resolve();
      assert.match(await queued, /"state":"queued"/);
      assert.deepEqual(ready, ['W4']);
    } finally {
      unsubscribe();
    }
    const expectedTask = service.leadRecord(id).tasks[3];
    const brief = await read('tasks/T4/BRIEF.md');
    const parsed = parseBrief(brief.content, 'T4');
    assert.ok(parsed.ok);
    const promote = () =>
      service.admitWorker(id, 'T4', {
        ...promotionSettings(expectedTask.workers[0]),
        appSessionId: 'worker-T4',
        brief: parsed.value,
        baseVersion: brief.version,
        planVersion: file.version,
        checkCurrent: () => {},
      });
    const [first, second] = await Promise.allSettled([promote(), promote()]);
    assert.ok(first.status === 'fulfilled' && first.value.state === 'working');
    assert.ok('settle' in first.value);
    assert.ok(second.status === 'rejected' && /still starting/.test(String(second.reason)));
    await first.value.settle('accepted');
    assert.deepEqual(service.readyQueuedWorkers(id), []);
  } finally {
    resume.resolve();
    await queued;
  }
});

test('a refused promotion keeps its FIFO place ahead of a same-clock arrival', async (t) => {
  t.mock.method(Date, 'now', () => Date.UTC(2026, 11, 13, 10));
  const { call, service, id, read } = await project(t);
  await call('update_plan', { ...plan, tasks: [...tasks, { ...tasks[0], id: 'T5' }] });
  for (const task of ['T1', 'T2', 'T3']) await call('start_agent', { ...start, task });
  assert.match(await call('start_agent', { ...start, task: 'T5' }), /"queue_position":1/);
  await call('interrupt_agent', end);

  const expectedTask = service.leadRecord(id).tasks.find((task) => task.id === 'T5');
  assert.ok(expectedTask);
  const brief = await read('tasks/T5/BRIEF.md');
  const parsed = parseBrief(brief.content, 'T5');
  assert.ok(parsed.ok);
  const promoted = await service.admitWorker(id, 'T5', {
    ...promotionSettings(expectedTask.workers[0]),
    appSessionId: 'worker-T5',
    brief: parsed.value,
    baseVersion: brief.version,
    planVersion: (await read('PLAN.md')).version,
    checkCurrent: () => {},
  });
  assert.ok(promoted.state === 'working' && 'settle' in promoted);
  assert.match(await call('start_agent', { ...start, task: 'T4' }), /"state":"queued"/);
  await promoted.settle('refused');

  assert.deepEqual(service.readyQueuedWorkers(id), ['W4']);
});

test('a wake queued during a lead tool call does not refuse it, but a task change does', async (t) => {
  const { service, id, call } = await project(t);
  await call('update_plan', plan);
  await call('start_agent', start);
  const readPlan = service.readPlan.bind(service);
  let meanwhile: (() => Promise<void>) | undefined;
  t.mock.method(service, 'readPlan', async (projectId: string) => {
    const change = meanwhile;
    meanwhile = undefined;
    await change?.();
    return readPlan(projectId);
  });
  const queueMessage = (text: string) => async () => {
    await service.queueWake(id, { kind: 'message', text });
  };

  meanwhile = queueMessage('Also the changelog');
  await call('route', { task: 'T1' });
  meanwhile = queueMessage('And the README');
  assert.match(await call('start_agent', { ...start, task: 'T2' }), /"state":"working"/);
  assert.deepEqual(
    service.leadRecord(id).inbox.map(({ text }) => text),
    ['Also the changelog', 'And the README'],
  );

  meanwhile = async () => {
    await service.releaseWorker(id, 'W1', 'done');
  };
  await call('route', { task: 'T1' }, /^This Project changed\. Check list_agents and try again\.$/);
});
