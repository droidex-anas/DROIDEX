import assert from 'node:assert/strict';
import test from 'node:test';
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type * as Protocol from '@droidex/protocol';
import { FAMILIAR_PREEXISTING_SESSIONS_PER_WORKSPACE } from './sessionListFilter.js';
import { providerSessionJsonl } from './testing/providerSessionFixtures.js';
import { persistTestSummaries } from './testing/historyPersistenceFixture.js';
import { sessionSummary } from './testing/sessionSummaryFixture.js';

const originalHome = process.env.HOME;
const home = mkdtempSync(join(tmpdir(), 'droid-session-scoping-home-'));
process.env.HOME = home;

const { HistoryIndex } = await import('./history.js');
const { SessionManager } = await import('./SessionManager.js');

const workspace = join(home, 'repo');

test.after(() => {
  if (originalHome === undefined) delete process.env.HOME;
  else process.env.HOME = originalHome;
  rmSync(home, { recursive: true, force: true });
});

// A session file a Droid CLI (or any other client) left behind. `ageRank` orders
// the folder: 0 is the newest. mtime is the recency signal the list sorts by.
function writePreexistingSession(id: string, cwd: string, ageRank: number): string {
  const dir = join(home, '.factory', 'sessions');
  mkdirSync(dir, { recursive: true });
  const path = join(dir, `${id}.jsonl`);
  writeFileSync(
    path,
    providerSessionJsonl({
      type: 'session_start',
      cwd,
      sessionTitle: `CLI chat ${id}`,
      settings: { interactionMode: 'auto' },
    }),
  );
  const modified = new Date(Date.UTC(2026, 0, 1) + (100 - ageRank) * 60_000);
  utimesSync(path, modified, modified);
  return path;
}

async function listSessions(
  command: Extract<Protocol.ClientCommand, { type: 'sessions.list' }>,
): Promise<Extract<Protocol.ServerEvent, { type: 'sessions.list' }>> {
  const events: Protocol.ServerEvent[] = [];
  const manager = new SessionManager((event) => events.push(event));
  try {
    await manager.handle(command);
  } finally {
    await manager.shutdown();
  }
  const list = events.filter((event) => event.type === 'sessions.list').at(-1);
  assert.ok(list?.type === 'sessions.list', 'the command publishes a session list');
  return list;
}

const PREEXISTING_COUNT = 12;
for (let rank = 0; rank < PREEXISTING_COUNT; rank++) {
  writePreexistingSession(`cli-${String(rank)}`, workspace, rank);
}
// The oldest file in the folder, but DROIDEX ran it.
writePreexistingSession('ours-oldest', workspace, PREEXISTING_COUNT + 10);
const index = new HistoryIndex();
persistTestSummaries([
  sessionSummary({ appSessionId: 'ours-oldest', cwd: workspace, workspaceKind: 'folder' }),
]);
index.close();

test('opening a folder lists the newest pre-existing sessions, every session DROIDEX ran, and a count of the rest', async () => {
  const list = await listSessions({ type: 'sessions.list', workspaceCwds: [workspace] });

  const preexisting = list.sessions.filter((session) => session.appSessionId.startsWith('cli-'));
  assert.deepEqual(
    preexisting.map((session) => session.appSessionId),
    ['cli-0', 'cli-1', 'cli-2', 'cli-3', 'cli-4'],
  );
  assert.equal(preexisting.length, FAMILIAR_PREEXISTING_SESSIONS_PER_WORKSPACE);
  assert.deepEqual(list.earlierSessionsByCwd, {
    [workspace]: PREEXISTING_COUNT - FAMILIAR_PREEXISTING_SESSIONS_PER_WORKSPACE,
  });
  // The oldest file in the folder stays listed because DROIDEX ran it.
  assert.ok(list.sessions.some((session) => session.appSessionId === 'ours-oldest'));
  assert.equal(list.sessions.length, FAMILIAR_PREEXISTING_SESSIONS_PER_WORKSPACE + 1);
});

test('showing earlier sessions lists the whole folder, clears its count, and opens their complete history', async () => {
  const events: Protocol.ServerEvent[] = [];
  const manager = new SessionManager((event) => events.push(event));
  try {
    await manager.handle({
      type: 'sessions.list',
      workspaceCwds: [workspace],
      revealEarlierCwds: [workspace],
    });
    // cli-11 is the oldest pre-existing session, withheld until revealed.
    await manager.handle({ type: 'session.loadHistory', appSessionId: 'cli-11' });
  } finally {
    await manager.shutdown();
  }

  const list = events.filter((event) => event.type === 'sessions.list').at(-1);
  assert.ok(list?.type === 'sessions.list');
  assert.equal(list.sessions.length, PREEXISTING_COUNT + 1);
  assert.deepEqual(list.earlierSessionsByCwd, {});

  const history = events.filter((event) => event.type === 'session.history').at(-1);
  assert.ok(history?.type === 'session.history');
  assert.equal(history.appSessionId, 'cli-11');
  assert.deepEqual(
    history.transcripts.map((entry) => [entry.kind, entry.author, entry.text]),
    [
      ['text', 'user', 'hello'],
      ['text', undefined, 'hello'],
    ],
  );
});

test('a workspace realpath lists sessions recorded through its symlink, even after deletion', async () => {
  const checkout = join(home, 'symlinked-checkout');
  const alias = join(home, 'symlinked-alias');
  mkdirSync(checkout, { recursive: true });
  symlinkSync(checkout, alias, 'junction');
  writePreexistingSession('cli-symlinked-root', alias, 30);

  const deletedCheckout = join(home, 'deleted-checkout');
  const deletedAlias = join(home, 'deleted-alias');
  mkdirSync(deletedCheckout, { recursive: true });
  symlinkSync(deletedCheckout, deletedAlias, 'junction');
  const canonicalDeletedCheckout = realpathSync(deletedCheckout);
  writePreexistingSession('cli-symlinked-deleted', deletedAlias, 31);
  rmSync(deletedCheckout, { recursive: true, force: true });

  const list = await listSessions({
    type: 'sessions.list',
    workspaceCwds: [realpathSync(checkout), canonicalDeletedCheckout],
  });

  assert.deepEqual(
    list.sessions
      .filter((session) => session.appSessionId.startsWith('cli-symlinked-'))
      .map((session) => [session.appSessionId, session.cwd])
      .sort(),
    [
      ['cli-symlinked-deleted', canonicalDeletedCheckout],
      ['cli-symlinked-root', realpathSync(checkout)],
    ],
  );
});
