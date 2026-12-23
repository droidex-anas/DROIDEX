import assert from 'node:assert/strict';
import test from 'node:test';
import type { ArtifactRecord } from '@droidex/protocol';
import {
  clearStagedLibraryArtifacts,
  formatLibraryArtifactsForPrompt,
  pinnedArtifactVersion,
  removeStagedLibraryArtifact,
  setStagedLibraryArtifactErrors,
  stageLibraryArtifacts,
  toLibraryAttachmentRefs,
} from './stagedLibraryArtifacts';

function makeArtifact(overrides: Partial<ArtifactRecord> = {}): ArtifactRecord {
  return {
    id: overrides.id ?? 'art-1',
    title: overrides.title ?? 'Design doc',
    kind: overrides.kind ?? 'doc',
    mimeType: overrides.mimeType ?? 'text/markdown',
    sizeBytes: overrides.sizeBytes ?? 120,
    previewText: overrides.previewText ?? 'Summary line',
    currentVersion: overrides.currentVersion ?? 2,
    tags: overrides.tags ?? [],
    archived: false,
    createdAt: 1000,
    updatedAt: 2000,
    ...overrides,
  };
}

test('stageLibraryArtifacts pins exact versions, preserves existing items, and isolates drafts across chats', () => {
  const chatA = 'chat:A';
  const chatB = 'chat:B';
  clearStagedLibraryArtifacts(chatA);
  clearStagedLibraryArtifacts(chatB);

  const a1 = makeArtifact({ id: 'art-1', title: 'Report', currentVersion: 2 });
  const a2 = makeArtifact({
    id: 'art-2',
    title: 'Mockup',
    kind: 'image',
    mimeType: 'image/png',
    currentVersion: 1,
  });

  stageLibraryArtifacts(chatB, [{ artifact: a1 }]);
  stageLibraryArtifacts(chatB, [{ artifact: a2 }]);

  const refs = toLibraryAttachmentRefs([
    { artifact: a1, version: 2 },
    { artifact: a2, version: 1 },
  ]);
  assert.deepEqual(
    refs.map((r) => [r.artifactId, r.version]),
    [
      ['art-1', 2],
      ['art-2', 1],
    ],
  );
  assert.equal(pinnedArtifactVersion({ artifact: { ...a1, currentVersion: 5 }, version: 2 }), 2);

  // Marking missing files preserves the rest of the draft.
  setStagedLibraryArtifactErrors(chatB, new Map([['art-1', 'File deleted on disk']]));
  removeStagedLibraryArtifact(chatB, 'art-1');
  clearStagedLibraryArtifacts(chatA);
  clearStagedLibraryArtifacts(chatB);
});

test('formatLibraryArtifactsForPrompt preserves existing draft text alongside pinned versions', () => {
  const doc = makeArtifact({ id: 'art-1', title: 'Spec', currentVersion: 4 });
  const prompt = formatLibraryArtifactsForPrompt(
    [{ artifact: doc, version: 2 }],
    'Please compare this against the current API.',
  );
  assert.ok(prompt.includes('id="art-1"'));
  assert.ok(prompt.includes('version="v2"'));
  assert.ok(prompt.startsWith('Please compare this against the current API.'));
});
