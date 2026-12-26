import assert from 'node:assert/strict';
import test from 'node:test';
import type { PrCheck, PrComment } from '../../../types/vcs';
import { initialPrDetailState, reducePrDetail } from './prDetailState';

const sampleCheck: PrCheck = {
  name: 'ci',
  workflow: null,
  bucket: 'pass',
  state: 'SUCCESS',
  description: '',
  link: null,
  startedAt: null,
  completedAt: null,
};

const sampleComment: PrComment = {
  id: 'c1',
  kind: 'comment',
  author: 'ana',
  body: 'Looks good',
  createdAt: null,
  url: null,
  state: null,
  reactions: [],
};

test('number change drops body, checks, comments, and cached diff', () => {
  const loaded = reducePrDetail(initialPrDetailState, {
    type: 'meta-success',
    generation: 0,
    body: 'Hi',
    commits: [],
    checks: [],
    comments: [],
    checksError: null,
    commentsError: null,
  });
  const next = reducePrDetail(loaded, { type: 'bind', cwd: '/repo', number: 2 });
  assert.equal(next.body, '');
  assert.equal(next.diff, null);
  assert.equal(next.loaded, false);
});

test('a stale generation settlement leaves the bound state untouched', () => {
  const bound = reducePrDetail(initialPrDetailState, { type: 'bind', cwd: '/repo', number: 1 });
  const rebound = reducePrDetail(bound, { type: 'bind', cwd: '/repo', number: 2 });
  const asked = reducePrDetail(rebound, { type: 'diff-request', generation: rebound.generation });
  const loaded = reducePrDetail(asked, {
    type: 'meta-success',
    generation: rebound.generation,
    body: 'PR 2',
    commits: [],
    checks: [sampleCheck],
    comments: [sampleComment],
    checksError: null,
    commentsError: null,
    metaError: null,
  });
  const withDiff = reducePrDetail(loaded, {
    type: 'diff-success',
    generation: rebound.generation,
    diff: 'diff 2',
  });

  assert.equal(
    reducePrDetail(withDiff, {
      type: 'meta-success',
      generation: bound.generation,
      body: 'PR 1',
      commits: [],
      checks: [],
      comments: [],
      checksError: 'stale checks failure',
      commentsError: null,
      metaError: null,
    }),
    withDiff,
  );
  assert.equal(
    reducePrDetail(withDiff, {
      type: 'diff-success',
      generation: bound.generation,
      diff: 'diff 1',
    }),
    withDiff,
  );
  assert.equal(
    reducePrDetail(withDiff, {
      type: 'diff-failure',
      generation: bound.generation,
      message: 'stale diff failure',
    }),
    withDiff,
  );
});
