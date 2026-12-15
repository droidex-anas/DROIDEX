import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { it, type TestContext } from 'node:test';
import { LibraryService } from './LibraryService.js';

function tempLibrary(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'droidex-library-test-'));
  const service = new LibraryService(dir);
  t.after(() => {
    service.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return { dir, service };
}

function capture(
  service: LibraryService,
  path: string,
  body: string,
  origin: { projectId?: string; appSessionId?: string },
) {
  writeFileSync(path, body);
  return service.captureSource(path, `sig-${body}`, {
    title: 'report.md',
    authorKind: 'agent',
    tags: origin.projectId ? ['project'] : ['workspace'],
    ...origin,
  });
}

it('an ordinary chat never writes into a Project card that a folded run points at', (t) => {
  const { dir, service } = tempLibrary(t);
  const first = join(dir, 'run-1-report.md');
  const second = join(dir, 'run-2-report.md');
  const project = capture(service, first, 'first run', { projectId: 'a' });
  assert.equal(
    capture(service, second, 'second run', { projectId: 'a' })?.artifact.id,
    project?.artifact.id,
  );

  const chat = capture(service, second, 'chat edit', { appSessionId: 'chat-1' });
  assert.notEqual(chat?.artifact.id, project?.artifact.id);
  assert.equal(chat?.artifact.projectId, undefined);
  const card = service.readArtifact(project?.artifact.id ?? '');
  assert.equal(card.artifact.versionCount, 2);
  assert.equal(card.artifact.projectId, 'a');
});

it("deleting one Project's card leaves another Project's card on the same path capturing", (t) => {
  const { dir, service } = tempLibrary(t);
  const shared = join(dir, 'report.md');
  const a = capture(service, shared, 'one', { projectId: 'a' });
  const b = capture(service, shared, 'one', { projectId: 'b' });
  assert.ok(a && b && a.artifact.id !== b.artifact.id);

  service.deleteArtifact(a.artifact.id);
  assert.equal(capture(service, shared, 'two', { projectId: 'a' }), undefined);
  const updated = capture(service, shared, 'three', { projectId: 'b' });
  assert.equal(updated?.artifact.id, b.artifact.id);
  assert.equal(updated?.artifact.versionCount, 2);

  // A startup scan names no owner, so it never brings a deleted Project card back.
  const only = join(dir, 'only-a.md');
  const solo = capture(service, only, 'one', { projectId: 'a' });
  service.deleteArtifact(solo?.artifact.id ?? '');
  assert.equal(capture(service, only, 'two', {}), undefined);
  assert.ok(capture(service, only, 'three', { appSessionId: 'chat-1' }));
});
