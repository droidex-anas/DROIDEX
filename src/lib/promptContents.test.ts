import assert from 'node:assert/strict';
import test from 'node:test';
import type { ArtifactRecord } from '@droidex/protocol';
import { formatLibraryArtifactsForPrompt } from '../features/library/stagedLibraryArtifacts';
import { withPastedTexts } from './pastedText';
import { promptContents, promptWords } from './promptContents';

const plan: ArtifactRecord = {
  id: 'plan',
  title: 'Launch plan.md',
  kind: 'doc',
  mimeType: 'text/markdown',
  ext: 'md',
  sizeBytes: 64,
  previewText: 'Ship on Friday.',
  currentVersion: 3,
  versionCount: 3,
  authorKind: 'user',
  tags: [],
  pinned: false,
  archived: false,
  createdAt: 1,
  updatedAt: 2,
};

const sent = (typed: string, pasted: string[]) =>
  withPastedTexts(formatLibraryArtifactsForPrompt([{ artifact: plan, version: 2 }], typed), pasted);

test('a sent prompt splits back into its words, pasted texts and Library files', () => {
  const contents = promptContents(sent('/visualize the dates', ['one\ntwo']));
  assert.equal(contents.text, '/visualize the dates');
  assert.deepEqual(contents.pastedTexts, ['one\ntwo']);
  assert.deepEqual(contents.artifacts, [
    { id: 'plan', kind: 'doc', title: 'Launch plan.md', version: 'v2', excerpt: 'Ship on Friday.' },
  ]);
});

test('Library tags inside a pasted text stay part of the paste', () => {
  const pasted = 'notes\n<library-artifact id="x" kind="doc" title="Not attached" version="v1" />';
  const contents = promptContents(sent('Read this', [pasted]));
  assert.deepEqual(contents.pastedTexts, [pasted]);
  assert.deepEqual(
    contents.artifacts.map((artifact) => artifact.title),
    ['Launch plan.md'],
  );
});

test('a prompt is named by its words, else by what it carried', () => {
  assert.equal(promptWords(sent('Check the dates', ['pasted'])), 'Check the dates');
  assert.equal(promptWords(sent('', ['pasted'])), 'pasted');
  assert.equal(promptWords(sent('', [])), 'Launch plan.md');
});
