import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { ArtifactRecord } from '@droidex/protocol';
import {
  claimPendingLibraryArtifacts,
  clearStagedLibraryArtifacts,
  stageLibraryArtifact,
  stageLibraryArtifactForNextDraft,
} from './stagedLibraryArtifacts.ts';
import { buildLibraryObjectUrl } from './libraryClient.ts';
import { serverWireMessage } from '../../lib/bridgeWireValidation.ts';

const sampleArtifact: ArtifactRecord = {
  id: 'art-1',
  kind: 'doc',
  title: 'Release Plan',
  mimeType: 'text/markdown',
  ext: '.md',
  sizeBytes: 42,
  authorKind: 'user',
  tags: [],
  previewText: '# Release',
  versionCount: 1,
  currentVersion: 1,
  pinned: false,
  archived: false,
  createdAt: 1,
  updatedAt: 1,
};

describe('library renderer helpers', () => {
  it('stages an artifact onto the active chat without queueing it for a future draft', () => {
    stageLibraryArtifact('chat:sess-active', { artifact: sampleArtifact, content: '# Plan' });
    assert.equal(claimPendingLibraryArtifacts('draft:next'), false);
    clearStagedLibraryArtifacts('chat:sess-active');

    stageLibraryArtifactForNextDraft({ artifact: sampleArtifact });
    assert.equal(claimPendingLibraryArtifacts('draft:next'), true);
    clearStagedLibraryArtifacts('draft:next');
  });

  it('returns null object URLs when the bridge HTTP port is unavailable (e.g. Remote port 0)', () => {
    assert.equal(buildLibraryObjectUrl({ port: 0, token: '' }, 'art-1'), null);
    assert.equal(buildLibraryObjectUrl({ port: -1, token: 'tok' }, 'art-1'), null);
    assert.equal(
      buildLibraryObjectUrl({ port: 4123, token: 'tok' }, 'art-1', { version: 2, download: true }),
      'http://127.0.0.1:4123/library/objects/art-1?token=tok&version=2&download=1',
    );
  });

  it('accepts direct per-client Library wire responses without requiring events.batch', () => {
    const snap = serverWireMessage({
      type: 'library.snapshot',
      requestId: 'req-1',
      snapshot: { artifacts: [], memories: [] },
    });
    assert.ok(snap && snap.type === 'library.snapshot');
    const search = serverWireMessage({
      type: 'library.artifact.search.result',
      requestId: 'req-2',
      artifacts: [],
    });
    assert.ok(search && search.type === 'library.artifact.search.result');
    const memSearch = serverWireMessage({
      type: 'library.memory.search.result',
      requestId: 'req-3',
      memories: [],
    });
    assert.ok(memSearch && memSearch.type === 'library.memory.search.result');
  });
});
