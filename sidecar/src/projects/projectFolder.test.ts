import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';

import { fileVersion, ProjectFolder } from './projectFolder.js';

async function folder(t: TestContext): Promise<ProjectFolder> {
  const root = await mkdtemp(join(tmpdir(), 'droidex-project-folder-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  return new ProjectFolder(root);
}

const handoff = '# T1 handoff\nstatus: working\nupdated: now\n';

test('a file outside the Project file names is refused, so no path leaves the folder', async (t) => {
  const files = await folder(t);
  for (const path of [
    '../secrets.md',
    'tasks/T1/../../x.md',
    'notes/Plan.md',
    'README.md',
    '/etc/hosts',
  ])
    await assert.rejects(files.write('p', path, 'x'), /is not a Project file/, path);
  await assert.rejects(files.read('p', 'tasks/T0/BRIEF.md'), /is not a Project file/);
});

test('an edit applies only to the version it was made from', async (t) => {
  const files = await folder(t);
  const first = await files.write('p', 'tasks/T1/HANDOFF.md', handoff);
  assert.equal(first, fileVersion(handoff));
  await assert.rejects(files.write('p', 'tasks/T1/HANDOFF.md', handoff), /already exists/);

  const done = handoff.replace('working', 'done');
  await files.write('p', 'tasks/T1/HANDOFF.md', done, first);
  await assert.rejects(
    files.write('p', 'tasks/T1/HANDOFF.md', handoff, first),
    /changed since you read it/,
  );
  assert.equal((await files.read('p', 'tasks/T1/HANDOFF.md')).content, done);
});

test('a file that breaks its grammar is refused with what to change, and LEAD.md is never written', async (t) => {
  const files = await folder(t);
  await assert.rejects(
    files.write('p', 'tasks/T1/HANDOFF.md', '# T1 handoff\nstatus: finished\nupdated: now\n'),
    /status:" set to one of/,
  );
  await assert.rejects(files.write('p', 'LEAD.md', '# LEAD: x\n'), /written by DROIDEX/);
  await files.write('p', 'notes/ci-flakes.md', 'Anything goes in a note.');
  assert.deepEqual(
    (await files.list('p')).map((file) => file.path),
    ['notes/ci-flakes.md'],
  );
});
