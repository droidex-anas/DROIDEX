import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, it } from 'node:test';
import { sqliteFts5UnavailableSkipReason } from '../historySearchSchema.js';
import { LibraryDatabase } from './libraryDatabase.js';
import { LibraryService } from './LibraryService.js';
import {
  hasSyncedObject,
  listArtifactSyncDigests,
  listMemorySyncDigests,
  readArtifactSyncBundles,
  readMemorySyncRows,
  readSyncedObject,
  upsertSyncedArtifacts,
  upsertSyncedMemories,
  writeSyncedObject,
} from './librarySync.js';

const cleanups: (() => void)[] = [];

// Newest first: Windows cannot remove a folder whose database is still open.
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'droidex-library-sync-'));
  cleanups.push(() => {
    rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

function openDatabase(path = join(tempDir(), 'library.db')): LibraryDatabase {
  const db = new LibraryDatabase(path);
  cleanups.push(() => {
    db.close();
  });
  return db;
}
const sha = (text: string): string => createHash('sha256').update(text).digest('hex');

const memory = (patch: Record<string, unknown> = {}) => ({
  id: 'm1',
  scope: 'preference',
  kind: 'rule',
  text: 'Prefer walnut desks.',
  created_at: 10,
  updated_at: 20,
  ...patch,
});

const artifact = (patch: Record<string, unknown> = {}) => ({
  id: 'a1',
  kind: 'doc',
  title: 'Plan',
  mime_type: 'text/markdown',
  created_at: 10,
  updated_at: 20,
  ...patch,
});

const version = (number: number, content: string, id = `v${String(number)}`) => ({
  id,
  artifact_id: 'a1',
  version: number,
  content_hash: sha(content),
  mime_type: 'text/markdown',
  created_at: 10,
});

it('takes a memory from a peer only when it is missing or strictly newer', () => {
  const db = openDatabase();
  assert.equal(upsertSyncedMemories(db, [memory()]), 1);
  assert.equal(upsertSyncedMemories(db, [memory({ text: 'Same time.' })]), 0);
  assert.equal(upsertSyncedMemories(db, [memory({ text: 'Older.', updated_at: 19 })]), 0);
  assert.equal(readMemorySyncRows(db, ['m1'])[0]?.text, 'Prefer walnut desks.');

  const retired = { status: 'retired', retired_reason: 'Changed', updated_at: 21 };
  assert.equal(upsertSyncedMemories(db, [memory(retired)]), 1);
  assert.deepEqual(
    listMemorySyncDigests(db).map((digest) => ({ ...digest })),
    [{ id: 'm1', updatedAt: 21, status: 'retired' }],
  );
  assert.equal(readMemorySyncRows(db, ['m1'])[0]?.retired_reason, 'Changed');
});

it('writes nothing from a batch with an invalid memory', () => {
  const db = openDatabase();
  const missingTime = memory({ id: 'm2', updated_at: undefined });
  assert.throws(() => upsertSyncedMemories(db, [memory(), missingTime]));
  assert.deepEqual(listMemorySyncDigests(db), []);
});

it(
  'finds a synced memory by its current words only',
  { skip: sqliteFts5UnavailableSkipReason() },
  () => {
    const db = openDatabase();
    const found = (word: string) =>
      db.stmt('SELECT memory_id FROM memories_fts WHERE memories_fts MATCH ?').all(word).length;
    upsertSyncedMemories(db, [memory({ topics_json: '["furniture"]' })]);
    assert.equal(found('walnut'), 1);
    assert.equal(found('furniture'), 1);
    upsertSyncedMemories(db, [memory({ text: 'Prefer oak desks.', updated_at: 30 })]);
    assert.equal(found('oak'), 1);
    assert.equal(found('walnut'), 0);
  },
);

it('carries a newer artifact over with its tags and versions', () => {
  const from = openDatabase();
  const to = openDatabase();
  const send = () => upsertSyncedArtifacts(to, readArtifactSyncBundles(from, ['a1']));
  const tags = (...names: string[]) =>
    names.map((tag) => ({ artifact_id: 'a1', tag, tag_lower: tag.toLowerCase() }));

  upsertSyncedArtifacts(from, [
    {
      artifact: artifact({ content_hash: sha('one') }),
      tags: tags('Draft', 'Ops'),
      versions: [version(1, 'one')],
    },
  ]);
  assert.equal(send(), 1);
  assert.equal(send(), 0);

  upsertSyncedArtifacts(from, [
    {
      artifact: artifact({
        title: 'Final plan',
        content_hash: sha('two'),
        version_count: 2,
        current_version: 2,
        updated_at: 30,
      }),
      tags: tags('Final'),
      versions: [version(1, 'one'), version(2, 'two')],
    },
  ]);
  assert.equal(send(), 1);

  const [bundle] = readArtifactSyncBundles(to, ['a1']);
  assert.deepEqual(bundle, readArtifactSyncBundles(from, ['a1'])[0]);
  assert.deepEqual(
    bundle?.tags.map(({ tag }) => tag),
    ['Final'],
  );
  assert.deepEqual(bundle?.objectHashes.toSorted(), [sha('one'), sha('two')].toSorted());
  assert.deepEqual(
    listArtifactSyncDigests(to).map((digest) => ({ ...digest })),
    [{ id: 'a1', updatedAt: 30, contentHash: sha('two'), versionCount: 2 }],
  );
});

it('keeps a version only this machine has and counts it, so the next save gets a free number', () => {
  const db = openDatabase();
  upsertSyncedArtifacts(db, [
    {
      artifact: artifact({ version_count: 2 }),
      tags: [],
      versions: [version(1, 'one'), version(2, 'mine')],
    },
  ]);
  const incoming = {
    artifact: artifact({ version_count: 1, updated_at: 30 }),
    tags: [],
    versions: [version(1, 'theirs', 'v1-peer')],
  };
  assert.equal(upsertSyncedArtifacts(db, [incoming]), 1);
  const [bundle] = readArtifactSyncBundles(db, ['a1']);
  assert.equal(bundle?.artifact.version_count, 2);
  assert.deepEqual(bundle?.versions.map(({ id }) => id).toSorted(), ['v1-peer', 'v2']);
});

it('opens an artifact that came from another Library, and saves the next version of it', () => {
  const library = () => {
    const root = tempDir();
    const service = new LibraryService(root);
    cleanups.push(() => {
      service.close();
    });
    const db = openDatabase(join(root, 'library', 'library.db'));
    return { service, db, objects: join(root, 'library', 'objects') };
  };
  const from = library();
  const to = library();
  const notes = { title: 'Notes', kind: 'doc', ext: '.md' } as const;
  const { id } = from.service.saveArtifact({ ...notes, content: '# One' });
  from.service.saveArtifact({ ...notes, id, content: '# Two' });

  const bundles = readArtifactSyncBundles(from.db, [id]);
  const hashes = bundles.flatMap(({ objectHashes }) => objectHashes);
  assert.equal(hashes.length, 2);
  for (const hash of hashes) {
    const bytes = readSyncedObject(from.objects, hash);
    assert.ok(bytes);
    assert.equal(hasSyncedObject(to.objects, hash), false);
    writeSyncedObject(to.objects, hash, bytes);
    assert.equal(hasSyncedObject(to.objects, hash), true);
  }
  assert.equal(upsertSyncedArtifacts(to.db, bundles), 1);

  assert.equal(to.service.readArtifact(id).content, '# Two');
  assert.equal(to.service.readArtifact(id, 1).content, '# One');
  to.service.saveArtifact({ ...notes, id, content: '# Three' });
  assert.equal(to.service.readArtifact(id).artifact.versionCount, 3);
});
it('refuses file bytes that do not match their hash, and a hash that is not one', () => {
  const objects = join(tempDir(), 'objects');
  assert.throws(() => {
    writeSyncedObject(objects, sha('expected'), Buffer.from('tampered'));
  }, /do not match/);
  assert.equal(hasSyncedObject(objects, sha('expected')), false);
  for (const hash of ['../library.sqlite', sha('x').toUpperCase(), sha('x').slice(1)]) {
    assert.throws(() => readSyncedObject(objects, hash), /Invalid/);
    assert.throws(() => hasSyncedObject(objects, hash), /Invalid/);
    assert.throws(() => {
      writeSyncedObject(objects, hash, Buffer.from('x'));
    }, /Invalid/);
  }
});
