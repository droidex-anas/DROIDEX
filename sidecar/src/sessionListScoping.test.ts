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

const DAY_MS = 24 * 60 * 60 * 1_000;
const SCOPING_BASE_MS = Date.now();

function writeDroidSession(id: string, cwd: string, ageRank: number, ageDays = 0): string {
  const dir = join(home, '.factory', 'sessions');
  mkdirSync(dir, { recursive: true });
  const path = join(dir, `${id}.jsonl`);
  writeFileSync(
    path,
    providerSessionJsonl({
      type: 'session_start',
      cwd,
      sessionTitle: `Chat ${id}`,
      settings: { interactionMode: 'auto' },
    }),
  );
  const modified = new Date(SCOPING_BASE_MS - ageDays * DAY_MS - (ageRank + 1) * 60_000);
  utimesSync(path, modified, modified);
  return path;
}

// Unowned outside Droid CLI sessions stay out of the sidebar, cache, and index.
for (let rank = 0; rank < 12; rank++) {
  writeDroidSession(`cli-${String(rank)}`, workspace, rank);
}
writeDroidSession('cli-ancient-30d', workspace, 0, 30);

// Owned sessions (more than 5) are all listed with no 5-per-folder cap.
const OWNED_COUNT = 7;
const ownedSummaries = Array.from({ length: OWNED_COUNT }, (_, i) => {
  const id = `ours-${String(i)}`;
  writeDroidSession(id, workspace, i + 20, i === OWNED_COUNT - 1 ? 30 : 0);
  return sessionSummary({
    appSessionId: id,
    cwd: workspace,
    workspaceKind: 'folder',
    updatedAt: SCOPING_BASE_MS - (i + 1) * 60_000,
  });
});

const index = new HistoryIndex();
persistTestSummaries(ownedSummaries);
index.close();

test('opening a folder lists all owned sessions and excludes unowned outside Droid CLI sessions', async () => {
  const events: Protocol.ServerEvent[] = [];
  const manager = new SessionManager((event) => events.push(event));
  try {
    await manager.handle({ type: 'sessions.list', workspaceCwds: [workspace] });
    await manager.handle({ type: 'session.loadHistory', appSessionId: 'ours-6' });
  } finally {
    await manager.shutdown();
  }

  const list = events.filter((event) => event.type === 'sessions.list').at(-1);
  assert.ok(list?.type === 'sessions.list');
  assert.deepEqual(
    list.sessions.map((session) => session.appSessionId),
    ownedSummaries.map((session) => session.appSessionId),
  );
  assert.equal(
    list.sessions.some((session) => session.appSessionId.startsWith('cli-')),
    false,
  );

  const history = events.filter((event) => event.type === 'session.history').at(-1);
  assert.ok(history?.type === 'session.history');
  assert.equal(history.appSessionId, 'ours-6');
  assert.deepEqual(
    history.transcripts.map((entry) => [entry.kind, entry.author, entry.text]),
    [
      ['text', 'user', 'hello'],
      ['text', undefined, 'hello'],
    ],
  );
});

test('a workspace realpath lists owned sessions recorded through its symlink, even after deletion', async () => {
  const checkout = join(home, 'symlinked-checkout');
  const alias = join(home, 'symlinked-alias');
  mkdirSync(checkout, { recursive: true });
  symlinkSync(checkout, alias, 'junction');
  writeDroidSession('owned-symlinked-root', alias, 30);

  const deletedCheckout = join(home, 'deleted-checkout');
  const deletedAlias = join(home, 'deleted-alias');
  mkdirSync(deletedCheckout, { recursive: true });
  symlinkSync(deletedCheckout, deletedAlias, 'junction');
  const canonicalDeletedCheckout = realpathSync(deletedCheckout);
  writeDroidSession('owned-symlinked-deleted', deletedAlias, 31);
  rmSync(deletedCheckout, { recursive: true, force: true });

  persistTestSummaries([
    sessionSummary({
      appSessionId: 'owned-symlinked-root',
      cwd: realpathSync(checkout),
      workspaceKind: 'folder',
    }),
    sessionSummary({
      appSessionId: 'owned-symlinked-deleted',
      cwd: canonicalDeletedCheckout,
      workspaceKind: 'folder',
    }),
  ]);

  const events: Protocol.ServerEvent[] = [];
  const manager = new SessionManager((event) => events.push(event));
  try {
    await manager.handle({
      type: 'sessions.list',
      workspaceCwds: [realpathSync(checkout), canonicalDeletedCheckout],
    });
  } finally {
    await manager.shutdown();
  }
  const list = events.filter((event) => event.type === 'sessions.list').at(-1);
  assert.ok(list?.type === 'sessions.list');

  assert.deepEqual(
    list.sessions
      .filter((session) => session.appSessionId.startsWith('owned-symlinked-'))
      .map((session) => [session.appSessionId, session.cwd])
      .sort(),
    [
      ['owned-symlinked-deleted', canonicalDeletedCheckout],
      ['owned-symlinked-root', realpathSync(checkout)],
    ],
  );
});
