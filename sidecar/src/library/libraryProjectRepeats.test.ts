import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { it } from 'node:test';
import { LibraryService } from './LibraryService.js';
import { createLibraryCommandHandler } from './libraryBridge.js';
import { captureFile } from './libraryCapture.js';

it('folds a project file written again in a new folder into versions of one artifact', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'droidex-library-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const service = new LibraryService(dir);
  const capture = (run: string, body: string, mtime: number) => {
    const path = join(dir, 'project', run, 'dark-shell.png');
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, body);
    utimesSync(path, mtime, mtime);
    return captureFile(service, { root: dir, path, from: 'project' }, { projectId: 'p1' });
  };
  try {
    const latest = capture('run-2', 'second', 200);
    assert.ok(latest);
    capture('run-1', 'first', 100);
    capture('run-2', 'second', 200);
    const [shell, ...rest] = service.searchArtifacts();
    assert.equal(rest.length, 0);
    assert.equal(shell.title, 'Dark shell');
    assert.equal(shell.versionCount, 2);
    assert.equal(shell.currentVersion, latest.artifact.currentVersion);
    assert.equal(shell.sourcePath, latest.artifact.sourcePath);
    assert.equal(shell.updatedAt, latest.artifact.updatedAt);

    const docPath = join(dir, 'dark-shell.md');
    writeFileSync(docPath, '# Dark shell');
    const doc = service.captureSource(docPath, 'doc', {
      title: 'dark-shell.md',
      authorKind: 'agent',
      tags: ['project'],
      projectId: 'p1',
    });
    assert.equal(doc?.artifact.kind, 'doc');
    assert.equal(service.searchArtifacts().length, 2);

    capture('run-3', 'second', 300);
    service.updateArtifact({ id: shell.id, archived: true });
    assert.equal(capture('run-1', 'changed', 400), undefined);
    assert.equal(capture('run-3', 'changed', 400), undefined);
    service.updateArtifact({ id: shell.id, archived: false });
    assert.equal(capture('run-1', 'changed', 400)?.artifact.id, shell.id);
  } finally {
    service.close();
  }
});

it('folds pre-upgrade project runs by format and preserves the keeper version, tags, and sources', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'droidex-library-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const service = new LibraryService(dir);
  const imagePaths = [join(dir, 'first', 'dark-shell.png'), join(dir, 'second', 'dark-shell.png')];
  const projectFile = { title: 'Dark shell', projectId: 'p1' };
  const { keeper, repeat, keeperVersionId, doc } = (() => {
    try {
      const keeper = service.saveArtifact({
        ...projectFile,
        sourcePath: imagePaths[0],
        content: 'identical image bytes',
        tags: ['project', 'keeper'],
        capturedAt: 100,
      });
      const repeat = service.saveArtifact({
        ...projectFile,
        sourcePath: imagePaths[1],
        content: 'identical image bytes',
        tags: ['project', 'second'],
        capturedAt: 200,
      });
      service.updateArtifact({ id: keeper.id, pinned: true });
      const doc = service.saveArtifact({
        ...projectFile,
        sourcePath: join(dir, 'dark-shell.md'),
        content: '# Dark shell',
        tags: ['project', 'document'],
      });
      return {
        keeper,
        repeat,
        keeperVersionId: service.readArtifact(keeper.id).versions[0].id,
        doc,
      };
    } finally {
      service.close();
    }
  })();
  const database = new DatabaseSync(join(dir, 'library', 'library.db'));
  try {
    database.exec("DELETE FROM library_meta WHERE key = 'fold_project_repeats_v1'");
  } finally {
    database.close();
  }

  const upgraded = new LibraryService(dir);
  try {
    const items = upgraded.searchArtifacts();
    assert.equal(items.length, 2);
    const [image] = items.filter((item) => item.kind === 'image');
    assert.equal(image.id, keeper.id);
    assert.deepEqual(image.tags, ['project', 'keeper', 'second']);
    assert.equal(image.versionCount, 2);
    const { versions, version } = upgraded.readArtifact(image.id);
    assert.equal(versions.find((entry) => entry.version === version)?.id, keeperVersionId);
    // A chat card saved with the folded repeat still opens the card it joined.
    assert.equal(upgraded.readArtifact(repeat.id).artifact.id, keeper.id);
    assert.deepEqual(
      items.find((item) => item.kind === 'doc'),
      doc,
    );

    upgraded.deleteArtifact(image.id);
    for (const path of imagePaths) {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, 'fresh image bytes');
      assert.equal(
        upgraded.captureSource(path, 'fresh', { ...projectFile, tags: ['project'] }),
        undefined,
      );
    }
    assert.deepEqual(upgraded.searchArtifacts(), [doc]);
  } finally {
    upgraded.close();
  }
});

it("browses without a Project team's own files, which a typed search, a pin and a new name still show", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'droidex-library-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const service = new LibraryService(dir);
  const run = createLibraryCommandHandler({
    library: service,
    syncLibrary: service.runBackfill.bind(service),
    emit: () => undefined,
  });
  const search = async (query?: string) => {
    const titles: string[] = [];
    await run({ type: 'library.artifact.search', requestId: 'search', query }, (event) => {
      if (event.type === 'library.artifact.search.result')
        titles.push(...event.artifacts.map(({ title }) => title));
    });
    return titles.sort();
  };
  try {
    service.saveArtifact({
      title: 'Launch report',
      kind: 'doc',
      content: 'Launched.',
      authorKind: 'agent',
      tags: ['project'],
    });
    const path = join(dir, 'handoff.md');
    writeFileSync(path, '# Launch handoff');
    const handoff = captureFile(service, { root: dir, path, from: 'project' }, { projectId: 'p1' });
    assert.ok(handoff);
    const { artifacts, artifactProjects, artifactTags, counts } = service.snapshot();
    assert.deepEqual(
      artifacts.map(({ title }) => title),
      ['Launch report'],
    );
    assert.equal(counts?.activeFiles, 1);
    assert.deepEqual(
      artifactProjects?.map(({ projectId, count }) => [projectId, count]),
      [[undefined, 1]],
    );
    assert.deepEqual(artifactTags, [{ tag: 'project', count: 1 }]);
    assert.deepEqual(await search(), ['Launch report']);
    assert.deepEqual(await search('launch'), ['Launch handoff', 'Launch report']);
    service.updateArtifact({ id: handoff.artifact.id, pinned: true });
    assert.deepEqual(await search(), ['Launch handoff', 'Launch report']);
    assert.equal(
      service.snapshot().artifactProjects?.find(({ projectId }) => projectId === 'p1')?.count,
      1,
    );
    service.updateArtifact({ id: handoff.artifact.id, pinned: false, title: 'Launch story' });
    assert.deepEqual(await search(), ['Launch report', 'Launch story']);
  } finally {
    service.close();
  }
});
