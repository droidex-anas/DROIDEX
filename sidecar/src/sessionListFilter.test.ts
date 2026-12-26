import assert from 'node:assert/strict';
import test from 'node:test';
import type { SessionSummary } from '@droidex/protocol';
import { filterSessionListSummaries } from './sessionListFilter.js';
import { sessionSummary } from './testing/sessionSummaryFixture.js';

const summary = (appSessionId: string, cwd: string, updatedAt: number): SessionSummary =>
  sessionSummary({ appSessionId, cwd, updatedAt });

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
