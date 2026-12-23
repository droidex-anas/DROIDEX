import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { LibraryService } from './LibraryService.js';

const UNASSIGNED_PROJECT_FILTER = '__unassigned__';
import { captureFile } from './libraryCapture.js';

function withLibrary(fn: (ctx: { lib: LibraryService; dir: string }) => void): void {
  const dir = mkdtempSync(join(tmpdir(), 'droidex-lib-attach-test-'));
  const lib = new LibraryService(join(dir, 'library'));
  try {
    fn({ lib, dir });
  } finally {
    lib.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

test('resolveAttachmentsForTurn pins exact artifact versions and never substitutes missing versions', () => {
  withLibrary(({ lib }) => {
    const v1 = lib.saveArtifact({
      title: 'Release notes',
      kind: 'doc',
      content: 'Version one body',
      mimeType: 'text/markdown',
      ext: '.md',
    });
    const v2 = lib.saveArtifact({
      id: v1.id,
      title: 'Release notes',
      kind: 'doc',
      content: 'Version two body — updated',
      mimeType: 'text/markdown',
      ext: '.md',
    });
    assert.equal(v1.currentVersion, 1);
    assert.equal(v2.currentVersion, 2);

    // Request exact v1: must return v1's backing file, not v2's.
    const exactV1 = lib.resolveAttachmentsForTurn([{ artifactId: v1.id, version: 1 }]);
    assert.equal(exactV1.missing.length, 0);
    assert.equal(exactV1.resolved.length, 1);
    assert.equal(exactV1.resolved[0].version, 1);
    assert.equal(readFileSync(exactV1.resolved[0].path, 'utf8'), 'Version one body');

    // Request exact v2: returns v2's backing file.
    const exactV2 = lib.resolveAttachmentsForTurn([{ artifactId: v1.id, version: 2 }]);
    assert.equal(exactV2.missing.length, 0);
    assert.equal(readFileSync(exactV2.resolved[0].path, 'utf8'), 'Version two body — updated');

    // Request a non-existent version: must fail explicitly without substituting v2.
    const badVersion = lib.resolveAttachmentsForTurn([{ artifactId: v1.id, version: 99 }]);
    assert.equal(badVersion.resolved.length, 0);
    assert.equal(badVersion.missing.length, 1);
    assert.equal(badVersion.missing[0].reason, 'version_not_found');

    // Delete v1's backing object file on disk: must report file_missing rather than silently falling back.
    unlinkSync(exactV1.resolved[0].path);
    const missingFile = lib.resolveAttachmentsForTurn([{ artifactId: v1.id, version: 1 }]);
    assert.equal(missingFile.resolved.length, 0);
    assert.equal(missingFile.missing.length, 1);
    assert.equal(missingFile.missing[0].reason, 'file_missing');

    // checkAttachments mirrors exact status per ref.
    const checks = lib.checkAttachments([
      { artifactId: v1.id, version: 1 },
      { artifactId: v1.id, version: 2 },
      { artifactId: 'does-not-exist', version: 1, title: 'Ghost' },
    ]);
    assert.equal(checks.length, 3);
    assert.equal(checks[0].ok, false);
    assert.equal(checks[1].ok, true);
    assert.equal(checks[2].ok, false);
    if (!checks[2].ok) assert.equal(checks[2].reason, 'not_found');
  });
});

test('Library sorting, normalized tags, and project/unassigned folder filters work accurately', () => {
  withLibrary(({ lib }) => {
    const alpha = lib.saveArtifact({
      title: 'Alpha spec',
      kind: 'doc',
      content: 'a'.repeat(50),
      mimeType: 'text/markdown',
      ext: '.md',
      tags: ['launch', 'q3'],
      projectId: 'proj-a',
      projectTitle: 'Project A',
    });
    const zebra = lib.saveArtifact({
      title: 'Zebra report',
      kind: 'doc',
      content: 'z'.repeat(400),
      mimeType: 'text/markdown',
      ext: '.md',
      tags: ['launch', 'finance'],
      projectId: 'proj-b',
      projectTitle: 'Project B',
    });
    const middle = lib.saveArtifact({
      title: 'Middle notes',
      kind: 'doc',
      content: 'm'.repeat(150),
      mimeType: 'text/markdown',
      ext: '.md',
      tags: ['finance'],
    });

    // Sort by name (A -> Z)
    const byName = lib.searchArtifacts({ sortBy: 'name' });
    assert.deepEqual(
      byName.map((a) => a.title),
      ['Alpha spec', 'Middle notes', 'Zebra report'],
    );

    // Sort by size (largest first)
    const bySize = lib.searchArtifacts({ sortBy: 'size' });
    assert.deepEqual(
      bySize.map((a) => a.title),
      ['Zebra report', 'Middle notes', 'Alpha spec'],
    );

    // Normalized tag filter & tag counts
    const financeOnly = lib.searchArtifacts({ tag: 'finance', sortBy: 'name' });
    assert.deepEqual(
      financeOnly.map((a) => a.id),
      [middle.id, zebra.id],
    );
    const tagCounts = lib.listArtifactTags();
    assert.equal(tagCounts.find((t) => t.tag === 'launch')?.count, 2);
    assert.equal(tagCounts.find((t) => t.tag === 'finance')?.count, 2);
    assert.equal(tagCounts.find((t) => t.tag === 'q3')?.count, 1);

    // Updating tags syncs normalized artifact_tags immediately
    lib.updateArtifact({ id: alpha.id, tags: ['updated-tag'] });
    const afterEdit = lib.listArtifactTags();
    assert.equal(
      afterEdit.find((t) => t.tag === 'q3'),
      undefined,
    );
    assert.equal(afterEdit.find((t) => t.tag === 'updated-tag')?.count, 1);

    // Project folder vs Unassigned folder filtering
    const projA = lib.searchArtifacts({ projectId: 'proj-a' });
    assert.deepEqual(
      projA.map((a) => a.id),
      [alpha.id],
    );
    const unassigned = lib.searchArtifacts({ projectId: UNASSIGNED_PROJECT_FILTER });
    assert.deepEqual(
      unassigned.map((a) => a.id),
      [middle.id],
    );

    // Snapshot includes artifactTags and accurate counts
    const snap = lib.snapshot();
    assert.equal(snap.artifacts.length, 3);
    assert.ok(snap.artifactTags && snap.artifactTags.some((t) => t.tag === 'updated-tag'));
  });
});

test('a tag filters and counts its files whatever its capitals', () => {
  withLibrary(({ lib }) => {
    const save = (title: string, tag: string) =>
      lib.saveArtifact({ title, kind: 'doc', content: title, tags: [tag] }).id;
    const ids = [save('One', 'Screens'), save('Two', 'screens')].sort();

    const tags = lib.listArtifactTags();
    assert.deepEqual(
      tags.map(({ count }) => count),
      [2],
    );
    const found = lib.searchArtifacts({ tag: tags[0].tag }).map(({ id }) => id);
    assert.deepEqual(found.sort(), ids);
  });
});

test('project folders count what their page lists and cover with the newest image', () => {
  withLibrary(({ lib }) => {
    const save = (
      title: string,
      kind: 'doc' | 'image' | 'change',
      project?: string,
      extra: { tags?: string[]; authorKind?: 'user' | 'agent' } = {},
    ) =>
      lib.saveArtifact({
        title,
        kind,
        content: title,
        ...(project ? { projectId: project, projectTitle: `Title of ${project}` } : {}),
        ...extra,
      });
    save('Brief', 'doc', 'proj-a');
    save('First shot', 'image', 'proj-a');
    save('Second shot', 'image', 'proj-a');
    save('Branch notes', 'change', 'proj-a');
    save('Pasted screenshot', 'image', 'proj-a', { tags: ['attachment'], authorKind: 'user' });
    const archived = save('Old brief', 'doc', 'proj-a');
    lib.updateArtifact({ id: archived.id, archived: true });
    save('Loose note', 'doc');
    // A project the user only ever sent files to has no work of its own to show.
    save('Sent file', 'doc', 'proj-b', { tags: ['attachment'], authorKind: 'user' });

    const folders = lib.snapshot().artifactProjects ?? [];
    assert.equal(folders.length, 2);
    const projectA = folders.find((folder) => folder.projectId === 'proj-a');
    assert.equal(projectA?.projectTitle, 'Title of proj-a');
    assert.equal(projectA?.count, 3);
    assert.deepEqual(projectA?.kinds, { doc: 1, image: 2, file: 1 });
    const loose = folders.find((folder) => folder.projectId === undefined);
    assert.equal(loose?.count, 1);
    assert.equal(loose?.cover, undefined);

    // The count is the page's own list, without the attached file.
    const listed = lib.searchArtifacts({
      projectId: 'proj-a',
      excludeKind: 'change',
      uploads: 'exclude',
    });
    assert.equal(listed.length, projectA?.count);
    assert.equal(
      projectA?.cover?.artifactId,
      listed.find((artifact) => artifact.kind === 'image')?.id,
    );
  });
});

test('reading a version that does not exist fails instead of returning the current copy', () => {
  withLibrary(({ lib }) => {
    const artifact = lib.saveArtifact({
      title: 'Brief',
      kind: 'doc',
      mimeType: 'text/markdown',
      ext: '.md',
      content: 'Current words',
    });
    assert.equal(lib.readArtifact(artifact.id, 1).content, 'Current words');
    assert.throws(() => lib.readArtifact(artifact.id, 9), /no version 9/);
  });
});

test('captureFile short-circuits unchanged files on repeat scans and re-captures when modified', () => {
  withLibrary(({ lib, dir }) => {
    const file = join(dir, 'summary.md');
    writeFileSync(file, 'Initial content', 'utf8');
    const origin = { appSessionId: 'chat-1', projectId: 'p1', projectName: 'P1' };

    const first = captureFile(lib, { root: dir, path: file, from: 'output' }, origin);
    assert.ok(first);
    assert.equal(first.artifact.currentVersion, 1);

    // Second scan of unchanged file hits the verified-capture cache and returns changed: false.
    const repeat = captureFile(lib, { root: dir, path: file, from: 'output' }, origin);
    assert.ok(repeat);
    assert.equal(repeat.changed, false);
    assert.equal(repeat.artifact.id, first.artifact.id);

    // Modify file (different size guarantees mtime/size key changes): must capture v2.
    writeFileSync(file, 'Initial content with a second revision appended', 'utf8');
    const updated = captureFile(lib, { root: dir, path: file, from: 'output' }, origin);
    assert.ok(updated);
    assert.equal(updated.artifact.id, first.artifact.id);
    assert.equal(updated.artifact.currentVersion, 2);
  });
});
