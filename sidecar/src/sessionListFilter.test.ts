import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import test from 'node:test';
import type { SessionSummary } from '@droidex/protocol';
import { filterSessionListSummaries } from './sessionListFilter.js';
import { sessionSummary } from './testing/sessionSummaryFixture.js';

const summary = (appSessionId: string, cwd: string, updatedAt: number): SessionSummary =>
  sessionSummary({ appSessionId, cwd, updatedAt });

const nothingIsAppOwned = () => false;

test('a workspace open lists every session DROIDEX ran and only the newest pre-existing ones until revealed', () => {
  const summaries = [
    summary('other-workspace', '/repo/other', 200),
    ...Array.from({ length: 9 }, (_, i) => summary(`app-${String(i)}`, '/repo/app', i + 1)),
    ...Array.from({ length: 6 }, (_, i) => summary(`api-${String(i)}`, '/repo/api', i + 10)),
  ];

  const workspaceCwds = ['/repo/app', '/repo/api'];
  const isAppOwned = (row: SessionSummary) => ['app-8', 'app-0'].includes(row.appSessionId);
  const page = filterSessionListSummaries(summaries, { workspaceCwds }, isAppOwned);

  const api = ['api-5', 'api-4', 'api-3', 'api-2', 'api-1'];
  assert.deepEqual(
    page.sessions.map((row) => row.appSessionId),
    [...api, 'app-8', 'app-7', 'app-6', 'app-5', 'app-4', 'app-3', 'app-0'],
  );
  assert.deepEqual(page.earlierSessionsByCwd, { '/repo/app': 2, '/repo/api': 1 });

  const revealed = filterSessionListSummaries(
    summaries,
    { workspaceCwds, revealEarlierCwds: ['/repo/app'] },
    isAppOwned,
  );
  assert.deepEqual(
    revealed.sessions.map((row) => row.appSessionId),
    [...api, ...Array.from({ length: 9 }, (_, i) => `app-${String(8 - i)}`)],
  );
  assert.deepEqual(revealed.earlierSessionsByCwd, { '/repo/api': 1 });
});

test('relative, dot-segment, and symlinked cwd aliases share one canonical workspace budget', () => {
  const root = mkdtempSync(join(tmpdir(), 'droidex-session-filter-'));
  try {
    const target = join(root, 'workspace');
    const other = join(root, 'other');
    const link = join(root, 'workspace-link');
    mkdirSync(target, { recursive: true });
    mkdirSync(other, { recursive: true });
    symlinkSync(target, link, 'dir');

    const dotAlias = join(target, '.', '..', 'workspace');
    const relativeAlias = relative(process.cwd(), target);
    const summaries = [
      summary('s-0', target, 1),
      summary('s-1', link, 2),
      summary('s-2', dotAlias, 3),
      summary('s-3', relativeAlias, 4),
      summary('s-4', link, 5),
      summary('s-5', dotAlias, 6),
      summary('other-ws', other, 100),
    ];

    const page = filterSessionListSummaries(
      summaries,
      { workspaceCwds: [link] },
      nothingIsAppOwned,
    );

    assert.deepEqual(
      page.sessions.map((row) => row.appSessionId),
      ['s-5', 's-4', 's-3', 's-2', 's-1'],
    );
    assert.deepEqual(page.earlierSessionsByCwd, { [link]: 1 });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('folder-less and Project chats are never withheld, and an unscoped list is not bounded', () => {
  const summaries = [
    ...Array.from({ length: 7 }, (_, i) => summary(`plain-${String(i)}`, '', i + 1)),
    ...Array.from({ length: 7 }, (_, i) => summary(`app-${String(i)}`, '/repo/app', i + 20)),
    summary('other-workspace', '/repo/other', 100),
    { ...summary('worker', '/repo/other', 8), projectTools: 'worker-5' as const },
  ];

  const page = filterSessionListSummaries(
    summaries,
    { workspaceCwds: ['/repo/app'], includePlainChats: true },
    nothingIsAppOwned,
  );

  assert.deepEqual(
    page.sessions.map((row) => row.appSessionId),
    [
      'app-6',
      'app-5',
      'app-4',
      'app-3',
      'app-2',
      'worker',
      'plain-6',
      'plain-5',
      'plain-4',
      'plain-3',
      'plain-2',
      'plain-1',
      'plain-0',
    ],
  );
  assert.deepEqual(page.earlierSessionsByCwd, { '/repo/app': 2 });
  assert.equal(page.catalogComplete, undefined);
  assert.equal(
    filterSessionListSummaries(summaries, { includePlainChats: false }, nothingIsAppOwned)
      .catalogComplete,
    undefined,
  );

  const unscoped = filterSessionListSummaries(summaries, {}, nothingIsAppOwned);
  assert.equal(unscoped.sessions.length, summaries.length);
  assert.deepEqual(unscoped.earlierSessionsByCwd, {});
  assert.equal(unscoped.catalogComplete, true);
});
