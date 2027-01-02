import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { SQLInputValue } from 'node:sqlite';
import { isRecord } from '@droidex/protocol';
import { z } from 'zod';
import { parseJson, type LibraryDatabase } from './libraryDatabase.js';
import { LibraryObjectStore } from './libraryObjects.js';

type SyncRow = Record<string, unknown>;

export interface MemorySyncDigest {
  id: string;
  updatedAt: number;
  status: string;
}

export interface ArtifactSyncDigest {
  id: string;
  updatedAt: number;
  contentHash: string | null;
  versionCount: number;
}

/** A whole row as it is stored, with the columns a peer matches it by. */
type StoredRow = SyncRow & { id: string; updated_at: number };

export interface ArtifactSyncBundle {
  artifact: StoredRow;
  tags: (SyncRow & { tag: string; tag_lower: string })[];
  versions: (SyncRow & { id: string; version: number })[];
  /** Every stored file the artifact and its versions point to. */
  objectHashes: string[];
}

const OBJECT_HASH = /^[a-f0-9]{64}$/;

const id = z.string().min(1);
const nullableText = z.string().nullable().default(null);
const time = z.number().int().nonnegative();
const count = z.number().int().nonnegative();
const flag = z.union([z.literal(0), z.literal(1)]).default(0);
const objectHash = z.string().regex(OBJECT_HASH).nullable().default(null);
const authorKind = z.enum(['user', 'agent']).default('user');

// Their keys are the columns written. A column only a newer peer has is dropped.
const memoryRow = z.object({
  id,
  scope: z.enum(['profile', 'preference', 'workspace', 'team']),
  kind: z.enum(['rule', 'fact', 'profile']),
  text: z.string().min(1),
  when_condition: nullableText,
  topics_json: z.string().default('[]'),
  personal: flag,
  status: z.enum(['active', 'retired']).default('active'),
  workspace_key: nullableText,
  workspace_label: nullableText,
  project_id: nullableText,
  project_title: nullableText,
  source_kind: z.enum(['user', 'agent', 'import']).default('user'),
  source_label: nullableText,
  source_session_id: nullableText,
  source_quote: nullableText,
  source_harness: nullableText,
  source_hash: nullableText,
  replaces_id: nullableText,
  retired_by: nullableText,
  retired_reason: nullableText,
  teammate_id: nullableText,
  read_count: count.default(0),
  last_read_at: time.nullable().default(null),
  created_at: time,
  updated_at: time,
});

const artifactRow = z.object({
  id,
  kind: z.enum(['doc', 'table', 'image', 'design', 'file', 'change']),
  title: z.string(),
  mime_type: z.string(),
  ext: z.string().default(''),
  size_bytes: count.default(0),
  content_hash: objectHash,
  source_path: nullableText,
  author_kind: authorKind,
  app_session_id: nullableText,
  provider: nullableText,
  model_id: nullableText,
  project_id: nullableText,
  project_title: nullableText,
  thread_title: nullableText,
  tags_json: z.string().default('[]'),
  preview_text: z.string().default(''),
  design_link_json: nullableText,
  change_link_json: nullableText,
  version_count: count.default(1),
  current_version: count.default(1),
  pinned: flag,
  archived: flag,
  is_upload: flag,
  is_project_file: flag,
  created_at: time,
  updated_at: time,
});

const tagRow = z.object({ tag: z.string().min(1), tag_lower: z.string().min(1) });

const versionRow = z.object({
  id,
  version: z.number().int().positive(),
  content_hash: objectHash,
  size_bytes: count.default(0),
  mime_type: z.string(),
  ext: nullableText,
  preview_text: z.string().default(''),
  design_link_json: nullableText,
  change_link_json: nullableText,
  note: nullableText,
  author_kind: authorKind,
  app_session_id: nullableText,
  provider: nullableText,
  model_id: nullableText,
  created_at: time,
});

const artifactBundle = z.object({
  artifact: artifactRow,
  tags: z.array(tagRow),
  versions: z.array(versionRow),
});

function insertRow(
  db: LibraryDatabase,
  verb: 'INSERT' | 'INSERT OR REPLACE',
  table: string,
  row: Record<string, SQLInputValue>,
  onConflict = '',
): boolean {
  const columns = Object.keys(row);
  const { changes } = db
    .stmt(
      `${verb} INTO ${table} (${columns.join(', ')})
       VALUES (${columns.map(() => '?').join(', ')}) ${onConflict}`,
    )
    .run(...Object.values(row));
  return Number(changes) > 0;
}

/** Writes the row when it is missing here or strictly newer; true when it was written. */
function upsertNewer(
  db: LibraryDatabase,
  table: 'memories' | 'artifacts',
  row: Record<string, SQLInputValue>,
): boolean {
  const columns = Object.keys(row).filter((column) => column !== 'id');
  return insertRow(
    db,
    'INSERT',
    table,
    row,
    `ON CONFLICT(id) DO UPDATE SET ${columns.map((column) => `${column} = excluded.${column}`).join(', ')}
     WHERE excluded.updated_at > ${table}.updated_at`,
  );
}

function rowsByIds<Row>(
  db: LibraryDatabase,
  table: string,
  column: string,
  ids: readonly string[],
): Row[] {
  return db
    .stmt(`SELECT * FROM ${table} WHERE ${column} IN (SELECT value FROM json_each(?))`)
    .all(JSON.stringify(ids)) as Row[];
}

function searchableTags(json: string): string {
  return parseJson<string[]>(json, []).join(' ');
}

export function listMemorySyncDigests(db: LibraryDatabase): MemorySyncDigest[] {
  return db
    .stmt('SELECT id, updated_at AS updatedAt, status FROM memories')
    .all() as unknown as MemorySyncDigest[];
}

export function readMemorySyncRows(db: LibraryDatabase, ids: readonly string[]): StoredRow[] {
  return rowsByIds(db, 'memories', 'id', ids);
}

/** Takes in a peer's memories. One invalid row refuses the whole batch. */
export function upsertSyncedMemories(db: LibraryDatabase, rows: readonly SyncRow[]): number {
  const memories = z.array(memoryRow).parse(rows);
  return db.transaction(() => {
    let written = 0;
    for (const memory of memories) {
      if (!upsertNewer(db, 'memories', memory)) continue;
      written += 1;
      if (!db.hasFts5) continue;
      db.stmt('DELETE FROM memories_fts WHERE memory_id = ?').run(memory.id);
      insertRow(db, 'INSERT', 'memories_fts', {
        memory_id: memory.id,
        text: memory.text,
        when_condition: memory.when_condition ?? '',
        topics_text: searchableTags(memory.topics_json),
        workspace_label: memory.workspace_label ?? '',
        project_title: memory.project_title ?? '',
      });
    }
    return written;
  });
}

export function listArtifactSyncDigests(db: LibraryDatabase): ArtifactSyncDigest[] {
  return db
    .stmt(
      `SELECT id, updated_at AS updatedAt, content_hash AS contentHash, version_count AS versionCount
       FROM artifacts`,
    )
    .all() as unknown as ArtifactSyncDigest[];
}

export function readArtifactSyncBundles(
  db: LibraryDatabase,
  ids: readonly string[],
): ArtifactSyncBundle[] {
  return db.transaction(() =>
    rowsByIds<StoredRow>(db, 'artifacts', 'id', ids).map((artifact) => {
      type Owned = Pick<ArtifactSyncBundle, 'tags' | 'versions'>;
      const own = [artifact.id];
      const tags: Owned['tags'] = rowsByIds(db, 'artifact_tags', 'artifact_id', own);
      const versions: Owned['versions'] = rowsByIds(db, 'artifact_versions', 'artifact_id', own);
      const hashes = [artifact, ...versions].map((row) => row.content_hash);
      return {
        artifact,
        tags,
        versions,
        objectHashes: [...new Set(hashes.filter((hash) => typeof hash === 'string'))],
      };
    }),
  );
}

/** Takes in a peer's artifacts. One invalid bundle refuses the whole batch. */
export function upsertSyncedArtifacts(
  db: LibraryDatabase,
  bundles: readonly { artifact: SyncRow; tags: readonly SyncRow[]; versions: readonly SyncRow[] }[],
): number {
  const parsed = z.array(artifactBundle).parse(bundles);
  return db.transaction(() => {
    let written = 0;
    for (const { artifact, tags, versions } of parsed) {
      if (!upsertNewer(db, 'artifacts', artifact)) continue;
      written += 1;
      db.stmt('DELETE FROM artifact_tags WHERE artifact_id = ?').run(artifact.id);
      for (const tag of tags)
        insertRow(db, 'INSERT OR REPLACE', 'artifact_tags', { artifact_id: artifact.id, ...tag });
      // Both machines may have saved the same version number under ids of their own.
      for (const version of versions)
        insertRow(db, 'INSERT OR REPLACE', 'artifact_versions', {
          artifact_id: artifact.id,
          ...version,
        });
      // The next save is numbered version_count + 1, so it must cover versions only kept here.
      db.stmt(
        `UPDATE artifacts SET version_count = MAX(version_count,
           (SELECT COALESCE(MAX(version), 0) FROM artifact_versions WHERE artifact_id = artifacts.id))
         WHERE id = ?`,
      ).run(artifact.id);
      if (!db.hasFts5) continue;
      db.stmt('DELETE FROM artifacts_fts WHERE artifact_id = ?').run(artifact.id);
      insertRow(db, 'INSERT', 'artifacts_fts', {
        artifact_id: artifact.id,
        title: artifact.title,
        preview_text: artifact.preview_text,
        tags_text: searchableTags(artifact.tags_json),
        project_title: artifact.project_title ?? '',
        thread_title: artifact.thread_title ?? '',
      });
    }
    return written;
  });
}

/** The stored file with these bytes. Its name is the hash, mostly followed by an extension. */
function objectPath(objectsDir: string, hash: string): string | undefined {
  if (!OBJECT_HASH.test(hash)) throw new Error('Invalid Library object hash.');
  let names: string[];
  try {
    names = readdirSync(objectsDir);
  } catch (error) {
    if (isRecord(error) && error.code === 'ENOENT') return undefined;
    throw error;
  }
  const name = names.find((entry) => entry === hash || entry.startsWith(`${hash}.`));
  return name && join(objectsDir, name);
}

export function hasSyncedObject(objectsDir: string, hash: string): boolean {
  return objectPath(objectsDir, hash) !== undefined;
}

export function readSyncedObject(objectsDir: string, hash: string): Buffer | undefined {
  const path = objectPath(objectsDir, hash);
  return path === undefined ? undefined : readFileSync(path);
}

/** Stored without an extension, which the Library tries last for every file it opens. */
export function writeSyncedObject(objectsDir: string, hash: string, data: Buffer): void {
  if (!OBJECT_HASH.test(hash)) throw new Error('Invalid Library object hash.');
  if (createHash('sha256').update(data).digest('hex') !== hash)
    throw new Error('Library object bytes do not match their hash.');
  new LibraryObjectStore(objectsDir).put(data, '', hash);
}
