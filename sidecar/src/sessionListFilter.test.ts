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

test('a workspace open lists all owned sessions in the requested folders, newest first', () => {
  const summaries = [
    summary('other-workspace', '/repo/other', 200),
    ...Array.from({ length: 7 }, (_, i) => summary(`app-${String(i)}`, '/repo/app', i + 1)),
    ...Array.from({ length: 3 }, (_, i) => summary(`api-${String(i)}`, '/repo/api', i + 10)),
  ];

  const page = filterSessionListSummaries(summaries, {
    workspaceCwds: ['/repo/app', '/repo/api'],
  });

  assert.deepEqual(
    page.sessions.map((row) => row.appSessionId),
    ['api-2', 'api-1', 'api-0', 'app-6', 'app-5', 'app-4', 'app-3', 'app-2', 'app-1', 'app-0'],
  );
});

test("a Project's chats are listed though its folder is not open", () => {
  const worker = { ...summary('worker', '/repo/other', 5), projectTools: 'worker-5' as const };
  const page = filterSessionListSummaries(
    [worker, summary('other-workspace', '/repo/other', 200)],
    { workspaceCwds: ['/repo/app'], includePlainChats: true },
  );
  assert.deepEqual(page.sessions, [worker]);
});

test('relative, dot-segment, and symlinked cwd aliases match the same canonical workspace', () => {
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
      summary('other-ws', other, 100),
    ];

    const page = filterSessionListSummaries(summaries, { workspaceCwds: [link] });

    assert.deepEqual(
      page.sessions.map((row) => row.appSessionId),
      ['s-3', 's-2', 's-1', 's-0'],
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('folder-less chats require includePlainChats, and an unscoped list returns the complete catalog', () => {
  const summaries = [
    ...Array.from({ length: 3 }, (_, i) => summary(`plain-${String(i)}`, '', i + 1)),
    ...Array.from({ length: 7 }, (_, i) => summary(`app-${String(i)}`, '/repo/app', i + 20)),
    summary('other-workspace', '/repo/other', 100),
  ];

  const page = filterSessionListSummaries(summaries, {
    workspaceCwds: ['/repo/app'],
    includePlainChats: true,
  });

  assert.deepEqual(
    page.sessions.map((row) => row.appSessionId),
    [
      'app-6',
      'app-5',
      'app-4',
      'app-3',
      'app-2',
      'app-1',
      'app-0',
      'plain-2',
      'plain-1',
      'plain-0',
    ],
  );
  assert.equal(page.catalogComplete, undefined);
  assert.equal(
    filterSessionListSummaries(summaries, { includePlainChats: false }).catalogComplete,
    undefined,
  );

  const unscoped = filterSessionListSummaries(summaries, {});
  assert.equal(unscoped.sessions.length, summaries.length);
  assert.equal(unscoped.catalogComplete, true);
});
