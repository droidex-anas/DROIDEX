import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { WorktreeCreatedCard } from './WorktreeCreatedCard';

test('worktree creation renders as one quiet line, closed until asked', () => {
  const path = '/repo/.worktrees/f401/droid-control';
  const html = renderToStaticMarkup(createElement(WorktreeCreatedCard, { path }));

  assert.match(html, /Worktree created/);
  assert.match(html, /aria-expanded="false"/);
  assert.doesNotMatch(html, /Preparing worktree/);
});
