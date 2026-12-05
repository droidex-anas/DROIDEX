import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import { PrInbox } from './PrInbox';
import type { InboxPullRequest } from '../lib/prInbox';

function pr(
  partial: Partial<InboxPullRequest> & Pick<InboxPullRequest, 'number' | 'title' | 'cwd'>,
): InboxPullRequest {
  return {
    state: 'open',
    url: '',
    isDraft: false,
    headRefName: 'feat',
    baseRefName: 'main',
    mergeable: null,
    reviewDecision: null,
    additions: 1,
    deletions: 0,
    changedFiles: 1,
    createdAt: null,
    updatedAt: null,
    author: 'ana',
    reviewRequests: [],
    reviews: [],
    repoName: partial.cwd.split('/').filter(Boolean).pop() ?? 'repo',
    ...partial,
  };
}

function renderInbox(overrides: Partial<Parameters<typeof PrInbox>[0]> = {}): string {
  return renderToStaticMarkup(
    createElement(PrInbox, {
      prs: [
        pr({ number: 12, title: 'App PR', cwd: '/repos/droid-control', additions: 8 }),
        pr({ number: 3, title: 'Site PR', cwd: '/repos/clinic' }),
      ],
      viewerLogin: 'ana',
      repositoryCwds: ['/repos/droid-control', '/repos/clinic'],
      currentCwd: '/repos/droid-control',
      selectedCwd: '/repos/droid-control',
      selectedNumber: null,
      loading: false,
      error: null,
      repoErrors: [],
      backlogIds: new Set(),
      onSelect: () => undefined,
      onRetry: () => undefined,
      onToggleBacklog: () => undefined,
      ...overrides,
    }),
  );
}

test('only the selected row is current, and it shows the title, additions, and both branches', () => {
  const html = renderInbox({ selectedNumber: 12 });
  assert.match(html, /App PR/);
  assert.match(html, /\+8/);
  assert.match(html, /main ← feat/);
  assert.match(html, /aria-current="true"/);
  assert.doesNotMatch(renderInbox({ selectedNumber: null }), /aria-current/);
});

test('empty All tab copy follows the number of workspaces being scanned', () => {
  assert.match(
    renderInbox({
      prs: [],
      repositoryCwds: ['/repos/droid-control'],
      currentCwd: null,
      selectedNumber: null,
    }),
    /No open pull requests in this repo\./,
  );
  assert.match(
    renderInbox({ prs: [], currentCwd: null, selectedNumber: null }),
    /in these workspaces\./,
  );
});

test('the filters are a labelled tab list and the search field names itself', () => {
  const html = renderInbox();
  assert.match(html, /role="tablist"/);
  assert.match(html, /aria-label="Pull request filters"/);
  assert.match(html, /role="tab" aria-selected="true"[^>]*>All</);
  assert.match(html, /role="tab" aria-selected="false"[^>]*>Reviewing</);
  assert.match(html, /role="tab" aria-selected="false"[^>]*>Backlog</);
  assert.match(html, /aria-label="Search pull requests"/);
});

test('the current workspace lists its pull requests openly; others stay collapsed until selected', () => {
  const html = renderInbox();
  assert.match(html, /App PR/);
  assert.doesNotMatch(html, /Show droid-control pull requests/);
  assert.match(html, /Move to backlog/);
  assert.match(html, /aria-expanded="false"/);
  assert.match(html, /Show clinic pull requests/);
  assert.doesNotMatch(html, /Site PR/);

  // Selecting a pull request in another workspace opens that group.
  assert.match(renderInbox({ selectedCwd: '/repos/clinic', selectedNumber: 3 }), /Site PR/);
});

test('an empty other workspace does not show a zero count', () => {
  const html = renderInbox({
    prs: [pr({ number: 12, title: 'App PR', cwd: '/repos/droid-control' })],
    repoErrors: [
      {
        cwd: '/repos/clinic',
        repoName: 'clinic',
        message: 'GitHub could not find clinic.',
      },
    ],
  });
  assert.match(html, /Show clinic pull requests/);
  assert.doesNotMatch(html, />0</);
});

test('plain folders do not spam the all-repository scan but explain an explicit selection', () => {
  const folderError = {
    cwd: '/repos/plain-folder',
    repoName: 'plain-folder',
    message: 'Not a git repository.',
    reason: 'not_repository',
  };
  const html = renderInbox({
    prs: [pr({ number: 12, title: 'App PR', cwd: '/repos/droid-control' })],
    repositoryCwds: ['/repos/droid-control', '/repos/plain-folder'],
    currentCwd: '/repos/plain-folder',
    repoErrors: [folderError],
  });
  assert.doesNotMatch(html, /Not a git repository\./);
  assert.doesNotMatch(html, /plain-folder/);

  const selected = renderInbox({
    prs: [],
    repositoryCwds: ['/repos/droid-control', '/repos/plain-folder'],
    currentCwd: '/repos/plain-folder',
    repoErrors: [folderError],
    boardState: {
      tab: 'all',
      query: '',
      quickFilter: 'all',
      sort: 'priority',
      repoScope: '/repos/plain-folder',
    },
  });
  assert.match(selected, /Not a git repository\./);
});

test('a sole workspace keeps the repository menu available for explicit selection', () => {
  const html = renderInbox({
    prs: [],
    repositoryCwds: ['/folders/plain-folder'],
    currentCwd: '/folders/plain-folder',
    repoErrors: [
      {
        cwd: '/folders/plain-folder',
        repoName: 'plain-folder',
        message: 'Not a git repository.',
        reason: 'not_repository',
      },
    ],
  });
  assert.match(html, /aria-label="Filter by repository"/);
});
