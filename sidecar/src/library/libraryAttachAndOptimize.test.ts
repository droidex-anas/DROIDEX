import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { LibraryService } from './LibraryService.js';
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
