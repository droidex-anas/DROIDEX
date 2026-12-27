import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { GitWorktree } from '../types/vcs.js';
import { WorktreeRemovalDialog } from './WorktreeRemovalDialog.js';

const WORKTREE: GitWorktree = {
  path: '/repo/.worktrees/feature',
  head: 'abc123',
  branch: 'feature',
  bare: false,
  detached: false,
  locked: false,
  isMain: false,
  isCurrent: false,
};

function renderDialog({ changedFileCount = 0, isChecking = false } = {}): string {
  return renderToStaticMarkup(
    createElement(WorktreeRemovalDialog, {
      worktree: WORKTREE,
      changedFileCount,
      linkedSessionCount: 0,
      isMerged: false,
      isChecking,
      isRemoving: false,
      onCancel: () => undefined,
      onConfirm: () => undefined,
    }),
  );
}

test('dialog opens in a responsive checking state', () => {
  const html = renderDialog({ isChecking: true });
  assert.match(html, /Checking for unsaved changes/);
  assert.match(html, />Checking…</);
  assert.match(html, /disabled=""/);
});

test('only a dirty worktree warns that removal discards its changes', () => {
  const dirty = renderDialog({ changedFileCount: 3 });
  assert.match(dirty, /role="alertdialog"/);
  assert.match(dirty, /3 changed files will be permanently discarded/);
  assert.match(dirty, /This action cannot be undone/);
  assert.match(dirty, />Delete anyway</);

  const clean = renderDialog();
  assert.match(clean, /role="dialog"/);
  assert.match(clean, />Delete worktree</);
  assert.doesNotMatch(clean, /permanently discarded/);
});
