import assert from 'node:assert/strict';
import test from 'node:test';

import type { PrComment, PullRequest } from '../../../types/vcs';
import { droidReviewSeed, hasCubicActivity, prReviewOptions, repoKeyFromPrUrl } from './prReview';

const comment = (author: string): PrComment => ({
  id: author,
  kind: 'comment',
  author,
  body: 'x',
  createdAt: null,
  url: null,
  state: null,
  reactions: [],
});

test('cubic activity is recognised only from the documented account', () => {
  for (const login of ['cubic-dev-ai', 'cubic-dev-ai[bot]', 'Cubic-Dev-AI[bot]']) {
    assert.equal(hasCubicActivity([comment('ana'), comment(login)]), true, login);
  }
  for (const login of ['cubicle', 'ana', 'cubic-dev-ai-impostor', 'cubic-developer']) {
    assert.equal(hasCubicActivity([comment(login)]), false, login);
  }
  assert.equal(hasCubicActivity([]), false);
});

test('the cubic memory is keyed by repository, not by checkout', () => {
  assert.equal(
    repoKeyFromPrUrl('https://github.com/droidex-anas/droid-maxxing/pull/113'),
    'droidex-anas/droid-maxxing',
  );
  assert.equal(
    repoKeyFromPrUrl('https://github.com/Droidex-Anas/Droid-Maxxing/pull/113#issuecomment-1'),
    'droidex-anas/droid-maxxing',
  );
  assert.equal(repoKeyFromPrUrl('https://github.com/droidex-anas/droid-maxxing'), null);
  assert.equal(repoKeyFromPrUrl(null), null);
  assert.equal(repoKeyFromPrUrl(undefined), null);
});

test('review options follow installation and whether the pull request still accepts review', () => {
  const cases: [Parameters<typeof prReviewOptions>[0], string[]][] = [
    [{ cubicInstalled: false, kind: 'open' }, ['enable-cubic', 'droid']],
    [{ cubicInstalled: false, kind: 'merged' }, ['droid']],
    [{ cubicInstalled: false, kind: 'closed' }, ['droid']],
    [{ cubicInstalled: true, kind: 'draft' }, ['run-cubic', 'droid']],
    [{ cubicInstalled: true, kind: 'merged' }, ['droid']],
    [{ cubicInstalled: true, kind: 'closed' }, ['droid']],
  ];
  for (const [input, actions] of cases) {
    assert.deepEqual(
      prReviewOptions(input).map((option) => option.action),
      actions,
      JSON.stringify(input),
    );
  }
});

test('a local review seed trims empty values and carries the pull request identity', () => {
  const pr = {
    number: 128,
    title: '  Ship the review menu  ',
    url: '  https://github.com/o/r/pull/128  ',
  } as PullRequest;
  assert.equal(
    droidReviewSeed(pr),
    '/review Pull request #128: Ship the review menu\nhttps://github.com/o/r/pull/128',
  );
  assert.equal(
    droidReviewSeed({ ...pr, title: '', url: '   ' } as PullRequest),
    '/review Pull request #128',
  );
});
