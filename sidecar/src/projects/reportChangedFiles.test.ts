import assert from 'node:assert/strict';
import { appendFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';

import { git } from '../gitWorktrees.js';
import { project, start, tasks, toolCaller } from '../testing/leadToolFixture.js';
import { initWorktreeRepo } from '../testing/projectRuntimeFixture.js';
import { createProjectMcpServer } from './projectMcpServer.js';
import { createThreadWorkspace } from './threadWorkspace.js';

test('a report publishes the checkout file count against the original worktree commit', async (t) => {
  const { root, service, id, port, call: lead, open } = await project(t);
  await initWorktreeRepo(root);
  const {
    cwd: worktree,
    branch,
    baseCommit,
  } = await createThreadWorkspace({ cwd: root, title: 'T1' });
  const appSessionId = 'worker-W1';
  port.startWorker = async (_settings, bind) => {
    const assignment = { worktree, branch, baseCommit, appSessionId, ports: null };
    await bind(assignment);
    return assignment;
  };
  await lead('update_plan', { reason: 'Divide the work', tasks: tasks.slice(0, 2) });
  await lead('start_agent', start);
  const { assignmentId } = service.leadRecord(id).tasks[0].workers[0];
  assert.ok(assignmentId);
  const role = { projectId: id, role: 'worker', taskId: 'T1', workerId: 'W1' } as const;
  const call = toolCaller(
    createProjectMcpServer(role, service, {
      currentAttempt: () => ({ appSessionId, assignmentId, harness: 'codex', modelId: 'active' }),
    }),
  );
  const report = () => call('report', { status: 'blocked', message: 'Waiting for review.' });
  const count = () => service.read(id).tasks[0].workers[0].changedFiles;

  await report();
  assert.equal(count(), 0);

  await writeFile(join(worktree, 'committed.md'), 'Committed\n');
  await git(worktree, ['add', 'committed.md']);
  await git(worktree, [
    '-c',
    'user.name=Project Fixture',
    '-c',
    'user.email=test@example.invalid',
    'commit',
    '--no-gpg-sign',
    '-m',
    'Worker change',
  ]);
  const commit = await git(worktree, ['rev-parse', 'HEAD']);
  await git(root, ['update-ref', 'HEAD', commit]);
  await writeFile(join(worktree, 'staged.md'), 'Staged\n');
  await git(worktree, ['add', 'staged.md']);
  await appendFile(join(worktree, 'staged.md'), 'Edited again\n');
  await writeFile(join(worktree, 'untracked.md'), 'Untracked\n');
  await appendFile(join(root, '.git', 'info', 'exclude'), '\nignored.md\n');
  await writeFile(join(worktree, 'ignored.md'), 'Ignored\n');
  await call('report', { status: 'working', summary: 'Silent handoff' });
  assert.equal(count(), 0);
  await report();
  assert.equal(count(), 3);
  assert.equal((await open()).read(id).tasks[0].workers[0].changedFiles, 3);

  await rename(worktree, `${worktree}-moved`);
  await report();
  assert.equal(count(), undefined);
});
