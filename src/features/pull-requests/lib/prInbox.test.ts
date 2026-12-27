import assert from 'node:assert/strict';
import test from 'node:test';
import { selectedInboxPullRequest, type InboxPullRequest } from './prInbox';

function pr(
  partial: Partial<InboxPullRequest> & Pick<InboxPullRequest, 'number' | 'title'>,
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
    cwd: '/repo',
    repoName: 'repo',
    ...partial,
  };
}

test('selectedInboxPullRequest matches repository and number together', () => {
  const listed = [
    pr({ number: 1, title: 'A', cwd: '/repo/app' }),
    pr({ number: 1, title: 'B', cwd: '/repo/site' }),
  ];
  assert.equal(selectedInboxPullRequest(listed, '/repo/site', 1)?.title, 'B');
  assert.equal(selectedInboxPullRequest(listed, '/missing', 1), null);
});
