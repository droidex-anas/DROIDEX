import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { HistoryIndex as HistoryIndexType } from './history.js';
import { persistTestSummaries } from './testing/historyPersistenceFixture.js';
import { sessionSummary } from './testing/sessionSummaryFixture.js';

const originalHome = process.env.HOME;
const home = mkdtempSync(join(tmpdir(), 'droid-history-index-home-'));
process.env.HOME = home;

const {
  HistoryIndex,
  SESSION_INDEX_FILENAME,
  SESSION_SEARCH_INDEX_FILENAME,
  createHistorySessionFileCache,
  invalidateSessionIndex,
  resolveSessionChain,
} = await import('./history.js');

function reconcileHistoryIndex(
  index: HistoryIndexType,
  changes?: Array<{ providerSessionId: string; path: string }>,
): number {
  const db = new DatabaseSync(join(home, '.factory', 'droidex', SESSION_SEARCH_INDEX_FILENAME));
  const canonical = new DatabaseSync(join(home, '.factory', 'droidex', SESSION_INDEX_FILENAME), {
    readOnly: true,
  });
  try {
    const cache = createHistorySessionFileCache(db, canonical);
    const result = changes ? cache.reconcilePathChanges(changes) : cache.reconcileChanges();
    if (!index.applySessionFileReconciliation(result)) {
      index.replaceSessionFileSnapshot(cache.snapshot(result.changed));
    }
    return result.changed;
  } finally {
    canonical.close();
    db.close();
  }
}

test.after(() => {
  if (originalHome === undefined) delete process.env.HOME;
  else process.env.HOME = originalHome;
  rmSync(home, { recursive: true, force: true });
});

let seq = 0;
function nextId(prefix: string): string {
  seq += 1;
  return `${prefix}-${seq}`;
}

function writeSession(id: string): string {
  const dir = join(home, '.factory', 'sessions');
  mkdirSync(dir, { recursive: true });
  const lines = [
    JSON.stringify({
      type: 'session_start',
      cwd: '',
      sessionTitle: `Chat ${id}`,
      settings: { interactionMode: 'auto' },
    }),
  ];
  const path = join(dir, `${id}.jsonl`);
  writeFileSync(path, `${lines.join('\n')}\n`);
  return path;
}

test('session launch settings resolve the exact provider-scoped model and reasoning', () => {
  invalidateSessionIndex();
  const id = nextId('launch-settings');
  const path = writeSession(id);
  writeFileSync(
    path.replace(/\.jsonl$/, '.settings.json'),
    JSON.stringify({ model: 'custom:glm-5.2', reasoningEffort: 'max' }),
  );
  const index = new HistoryIndex();
  try {
    reconcileHistoryIndex(index, [{ providerSessionId: id, path }]);
    unlinkSync(path);
    unlinkSync(path.replace(/\.jsonl$/, '.settings.json'));
    assert.deepEqual(index.sessionLaunchSettings(id), {
      modelId: 'custom:glm-5.2',
      reasoningEffort: 'max',
    });
  } finally {
    index.close();
  }
});

test('resolveSessionChain reads each committed chain rewrite through the live index connection', () => {
  invalidateSessionIndex();
  const index = new HistoryIndex();
  try {
    const segments = [nextId('chain-s0'), nextId('chain-s1'), nextId('chain-s2')];
    const appId = nextId('chain-app');
    const publish = (id: string) => {
      reconcileHistoryIndex(index, [{ providerSessionId: id, path: writeSession(id) }]);
    };
    for (const id of segments) publish(id);
    persistTestSummaries([
      sessionSummary({
        appSessionId: appId,
        providerSessionId: segments[2],
        compactedFromProviderSessionIds: [segments[0], segments[1]],
      }),
    ]);
    // The live index shares its connection with chain resolution; persisting
    // through another connection must still be visible to the next read.
    assert.deepEqual(resolveSessionChain(appId, segments[2]), segments);

    const extended = nextId('chain-s3');
    publish(extended);
    persistTestSummaries([
      sessionSummary({
        appSessionId: appId,
        providerSessionId: extended,
        compactedFromProviderSessionIds: [...segments],
      }),
    ]);
    assert.deepEqual(resolveSessionChain(appId, extended), [...segments, extended]);
  } finally {
    index.close();
  }
});
