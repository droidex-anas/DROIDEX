// The local library (spec §7): immutable copies of saved frames under
// <profile>/canvas-library/<itemId>/. An item owns its source, the images that
// source names and its thumbnail, so it outlives the canvas it came from; the
// canvas and revision it records are provenance only. Like a kit, an item is
// named by the mutation that saved it, so a retried save finds the copy it
// already made.

import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, open, readdir, rename, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod/v3';
import { canvasLibraryDir } from '../droidexPaths.js';
import {
  imageMediaType,
  ownedAssetSchema,
  readImageIn,
  referencedAssetIds,
  type OwnedImage,
} from './canvasAssets.js';
import { canvasError, CanvasCommandError, storageFailure } from './canvasError.js';
import type { CanvasRevisionHistory } from './canvasRevisionHistory.js';
import type { CanvasWorkspace } from './CanvasWorkspace.js';
import type {
  CanvasCommand,
  CanvasReply,
  DesignSystemRef,
  LibraryItem,
  RevisionRef,
} from '@droidex/protocol';
import {
  CANVAS_LIMITS,
  canvasIdentifierSchema,
  designSystemRefSchema,
  dimensionPxSchema,
  revisionRefSchema,
  sourcePathSchema,
} from './schema.js';

/** The most items one listing answers with, newest first. */
const LIBRARY_LIST_LIMIT = 50;
/** The renderer saves a downscaled capture, so a picker row's preview stays small. */
const MAX_THUMBNAIL_BYTES = 512 * 1024;
export const MAX_THUMBNAIL_BASE64_LENGTH = Math.ceil(MAX_THUMBNAIL_BYTES / 3) * 4;

const ITEM_FILE = 'item.json';
const THUMBNAIL_FILE = 'thumbnail.png';
const SOURCE_DIRECTORY = 'files';
const IMAGES_DIRECTORY = 'images';
const STAGING_PREFIX = '.staging-';
const READ_FLAGS = constants.O_RDONLY | constants.O_NOFOLLOW;
const CREATE_FLAGS =
  constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW;

const MISSING_ITEM = 'That library item is not available. Choose another one.';
const DAMAGED_ITEM = 'That library item is damaged and cannot be used.';
const OUTDATED_ITEM = 'That library item was made by an earlier DROIDEX. Choose another one.';
const SAVE_RECOVERY = 'The library item could not be saved. Free some disk space and try again.';
const LIST_RECOVERY = 'The Canvas library could not be read.';
const REUSED_ID = 'That mutation ID already saved a different library item. Use a new mutation ID.';
const LINKED_STORAGE = 'The Canvas library holds a symbolic link and was not used.';
const NOT_PNG = 'A library thumbnail must be a PNG.';

/** A committed revision's whole source and the owned images it names. */
export interface RevisionCopy {
  files: ReadonlyMap<string, string>;
  designSystem: DesignSystemRef;
  images: OwnedImage[];
}

/** A revision a save copies, with the size its frame has on the source canvas. */
export interface FrameCopy extends RevisionCopy {
  width: number;
  height: number;
}

/** What a save names; the rest of the item comes from the revision it copies. */
type ItemRequest = Pick<LibraryItem, 'itemId' | 'name' | 'sourceCanvasId' | 'source'>;

export type LibraryCommand = Extract<
  CanvasCommand,
  { type: `canvas.${'saveLibraryItem' | 'listLibraryItems' | 'readLibraryThumbnail'}` }
>;

export function isLibraryCommand(command: CanvasCommand): command is LibraryCommand {
  return (
    command.type === 'canvas.saveLibraryItem' ||
    command.type === 'canvas.listLibraryItems' ||
    command.type === 'canvas.readLibraryThumbnail'
  );
}

const savedItemSchema = z
  .object({
    version: z.literal(2),
    item: z
      .object({
        itemId: canvasIdentifierSchema,
        name: z.string().min(1).max(CANVAS_LIMITS.maxFrameNameLength),
        sourceCanvasId: canvasIdentifierSchema,
        source: revisionRefSchema,
        width: dimensionPxSchema,
        height: dimensionPxSchema,
        designSystem: designSystemRefSchema,
      })
      .strict(),
    savedAt: z.number().int().nonnegative(),
    files: z.array(sourcePathSchema).max(CANVAS_LIMITS.maxSourceFilesPerDesign),
    images: z.array(ownedAssetSchema),
  })
  .strict();

type SavedItem = z.infer<typeof savedItemSchema>;

// Staging trees of saves still running, which a listing's sweep leaves alone;
// any other one is what a terminated run left behind.
const savesStaging = new Set<string>();
// An earlier DROIDEX's items are a stable fact about this profile, so a listing
// says each one once rather than once per read of the picker's search box.
const outdatedItems = new Set<string>();

export async function answerLibraryCommand(
  workspace: CanvasWorkspace,
  command: LibraryCommand,
): Promise<CanvasReply> {
  if (command.type === 'canvas.listLibraryItems')
    return { kind: 'libraryItems', items: await listLibraryItems(command.query) };
  if (command.type === 'canvas.readLibraryThumbnail') {
    const png = await readLibraryThumbnail(command.itemId);
    return { kind: 'libraryThumbnail', png: png?.toString('base64') ?? null };
  }
  const thumbnail =
    command.thumbnail === undefined ? null : Buffer.from(command.thumbnail, 'base64');
  if (thumbnail && imageMediaType(thumbnail) !== 'image/png')
    throw canvasError('invalid_input', NOT_PNG);
  const item = await saveLibraryItem(
    {
      itemId: command.mutationId,
      name: command.name,
      sourceCanvasId: command.canvasId,
      source: command.revision,
    },
    thumbnail,
    () => workspace.copyRevision(command.canvasId, command.revision),
  );
  return { kind: 'libraryItem', item };
}

/** Only a revision the design's history committed can be copied. */
export async function readRevisionCopy(
  history: CanvasRevisionHistory,
  root: string,
  canvasId: string,
  ref: RevisionRef,
): Promise<RevisionCopy> {
  const files = await history.readRevisionFiles(canvasId, ref.designId, ref.revisionId);
  const metadata = await history.readRevisionMetadata(canvasId, ref.designId, ref.revisionId);
  const images: OwnedImage[] = [];
  for (const assetId of referencedAssetIds(Object.values(files)))
    images.push(await readImageIn(join(root, canvasId), assetId));
  return { files: new Map(Object.entries(files)), designSystem: metadata.designSystem, images };
}

/**
 * Saves one immutable copy, or answers the copy this mutation already saved,
 * even after its source canvas is gone. The design system and size are the
 * revision's and its frame's, never the caller's word. A thumbnail is the
 * caller's picture of that revision; a retry's thumbnail never replaces one.
 */
export async function saveLibraryItem(
  request: ItemRequest,
  thumbnail: Buffer | null,
  readSource: () => Promise<FrameCopy>,
): Promise<LibraryItem> {
  const saved = await readSavedItem(request.itemId);
  if (saved) return sameSave(saved, request);
  const copy = await readSource();
  const item: LibraryItem = {
    ...request,
    width: copy.width,
    height: copy.height,
    designSystem: copy.designSystem,
  };
  const published = await publishItem(
    {
      version: 2,
      item,
      savedAt: Date.now(),
      files: [...copy.files.keys()],
      images: copy.images.map((image) => image.asset),
    },
    copy,
    thumbnail,
  );
  if (published) return item;
  // A racing retry of this save published first.
  const raced = await readSavedItem(request.itemId);
  if (!raced) throw canvasError('storage_failed', SAVE_RECOVERY);
  return sameSave(raced, request);
}

/** Items whose name contains the query, ignoring case; an empty query lists all. */
async function listLibraryItems(query: string): Promise<LibraryItem[]> {
  const needle = query.trim().toLocaleLowerCase();
  const root = canvasLibraryDir();
  let names: string[];
  try {
    if ((await lstat(root)).isSymbolicLink()) throw canvasError('storage_failed', LINKED_STORAGE);
    names = await readdir(root);
  } catch (error) {
    if (isCode(error, 'ENOENT')) return [];
    throw storageFailure(LIST_RECOVERY, error);
  }
  const matched: SavedItem[] = [];
  for (const name of names) {
    if (name.startsWith(STAGING_PREFIX)) {
      await discardStaging(join(root, name));
      continue;
    }
    if (!canvasIdentifierSchema.safeParse(name).success) continue;
    try {
      const saved = await readSavedItem(name);
      if (saved?.item.name.toLocaleLowerCase().includes(needle)) matched.push(saved);
    } catch (error) {
      if (error instanceof CanvasCommandError && error.message === OUTDATED_ITEM) {
        if (!outdatedItems.has(name)) {
          outdatedItems.add(name);
          console.error(`Library item ${name} was not listed because an earlier DROIDEX made it.`);
        }
        continue;
      }
      // One damaged item must not hide the rest of the library.
      console.error(`Library item ${name} was not listed:`, error);
    }
  }
  return matched
    .sort((left, right) => right.savedAt - left.savedAt)
    .slice(0, LIBRARY_LIST_LIMIT)
    .map((saved) => saved.item);
}

/** The item's own source and images, which a library seed copies into a canvas. */
export async function readLibraryCopy(itemId: string): Promise<RevisionCopy> {
  const saved = await readSavedItem(itemId);
  if (!saved) throw canvasError('not_found', MISSING_ITEM);
  const directory = itemPath(itemId);
  try {
    const files = new Map<string, string>();
    for (const path of saved.files) {
      const content = await readInside(directory, [SOURCE_DIRECTORY, ...path.split('/')]);
      files.set(path, content.toString('utf8'));
    }
    const images: OwnedImage[] = [];
    for (const asset of saved.images) {
      const bytes = await readInside(directory, [IMAGES_DIRECTORY, asset.assetId]);
      if (
        bytes.length !== asset.byteLength ||
        createHash('sha256').update(bytes).digest('hex') !== asset.assetId
      )
        throw canvasError('storage_failed', DAMAGED_ITEM);
      images.push({ asset, bytes });
    }
    return { files, designSystem: saved.item.designSystem, images };
  } catch (error) {
    throw storageFailure(DAMAGED_ITEM, error);
  }
}

/** The item's own thumbnail PNG, or null when it was saved without one. */
async function readLibraryThumbnail(itemId: string): Promise<Buffer | null> {
  if (!(await readSavedItem(itemId))) throw canvasError('not_found', MISSING_ITEM);
  const directory = itemPath(itemId);
  try {
    // A save never stores one this large, so a bigger file was written outside
    // DROIDEX; refuse it before reading instead of letting the renderer reject it.
    const { size } = await lstat(join(directory, THUMBNAIL_FILE));
    if (size > MAX_THUMBNAIL_BYTES) throw canvasError('storage_failed', DAMAGED_ITEM);
    return await readInside(directory, [THUMBNAIL_FILE]);
  } catch (error) {
    if (isCode(error, 'ENOENT')) return null;
    throw storageFailure(DAMAGED_ITEM, error);
  }
}

function sameSave(saved: SavedItem, request: ItemRequest): LibraryItem {
  const { itemId, name, sourceCanvasId, source } = saved.item;
  if (!isDeepStrictEqual({ itemId, name, sourceCanvasId, source }, request))
    throw canvasError('invalid_input', REUSED_ID);
  return saved.item;
}

/** A saved item's record, or null when no item has that ID. */
async function readSavedItem(itemId: string): Promise<SavedItem | null> {
  const directory = itemPath(itemId);
  let text: string;
  try {
    for (const path of [canvasLibraryDir(), directory]) {
      if ((await lstat(path)).isSymbolicLink()) throw canvasError('storage_failed', LINKED_STORAGE);
    }
    text = (await readInside(directory, [ITEM_FILE])).toString('utf8');
  } catch (error) {
    if (isCode(error, 'ENOENT')) return null;
    throw storageFailure(DAMAGED_ITEM, error);
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw canvasError('storage_failed', DAMAGED_ITEM);
  }
  const parsed = savedItemSchema.safeParse(value);
  if (!parsed.success || parsed.data.item.itemId !== itemId)
    throw canvasError('storage_failed', isEarlierRecord(value) ? OUTDATED_ITEM : DAMAGED_ITEM);
  return parsed.data;
}

/** A whole record this DROIDEX did not write, like a version 1 item. */
function isEarlierRecord(written: unknown): boolean {
  if (typeof written !== 'object' || written === null) return false;
  const { version } = written as Record<string, unknown>;
  return typeof version === 'number' && version < 2;
}

/**
 * Writes the whole item into a staging tree, flushes it, and publishes it in
 * one rename. A rename onto an existing item fails, which is what keeps a
 * published item immutable; false says another save got there first.
 */
async function publishItem(
  saved: SavedItem,
  copy: RevisionCopy,
  thumbnail: Buffer | null,
): Promise<boolean> {
  const root = canvasLibraryDir();
  const staging = join(root, `${STAGING_PREFIX}${randomUUID()}`);
  savesStaging.add(staging);
  try {
    await mkdir(root, { recursive: true });
    if ((await lstat(root)).isSymbolicLink()) throw canvasError('storage_failed', LINKED_STORAGE);
    await mkdir(staging);
    const directories = new Set([staging]);
    for (const [path, content] of copy.files)
      await writeInside(staging, [SOURCE_DIRECTORY, ...path.split('/')], content, directories);
    for (const { asset, bytes } of copy.images)
      await writeInside(staging, [IMAGES_DIRECTORY, asset.assetId], bytes, directories);
    if (thumbnail) await writeInside(staging, [THUMBNAIL_FILE], thumbnail, directories);
    await writeInside(staging, [ITEM_FILE], `${JSON.stringify(saved)}\n`, directories);
    // Deepest first, so each directory is flushed after the entries it holds.
    for (const directory of [...directories].sort((a, b) => b.length - a.length))
      await syncDirectory(directory);
    try {
      await rename(staging, itemPath(saved.item.itemId));
    } catch (error) {
      if (isCode(error, 'ENOTEMPTY') || isCode(error, 'EEXIST')) return false;
      throw error;
    }
    await syncDirectory(root);
    await syncDirectory(dirname(root));
    return true;
  } catch (error) {
    throw storageFailure(SAVE_RECOVERY, error);
  } finally {
    await rm(staging, { recursive: true, force: true }).catch(() => undefined);
    savesStaging.delete(staging);
  }
}

async function discardStaging(staging: string): Promise<void> {
  if (savesStaging.has(staging)) return;
  await rm(staging, { recursive: true, force: true }).catch((error: unknown) => {
    console.error('An unfinished library save was not cleaned up yet:', error);
  });
}

/** One new file under a fresh staging tree, recording each directory it made. */
async function writeInside(
  base: string,
  segments: string[],
  content: string | Buffer,
  directories: Set<string>,
): Promise<void> {
  let current = base;
  for (const segment of segments.slice(0, -1)) {
    current = join(current, segment);
    if (directories.has(current)) continue;
    await mkdir(current);
    directories.add(current);
  }
  const file = await open(join(base, ...segments), CREATE_FLAGS, 0o600);
  try {
    await file.writeFile(content);
    await file.sync();
  } finally {
    await file.close();
  }
}

/** One file below an item, refusing a link at any component on the way. */
async function readInside(base: string, segments: string[]): Promise<Buffer> {
  let current = base;
  for (const segment of segments.slice(0, -1)) {
    current = join(current, segment);
    if ((await lstat(current)).isSymbolicLink())
      throw canvasError('storage_failed', LINKED_STORAGE);
  }
  const file = await open(join(base, ...segments), READ_FLAGS);
  try {
    return await file.readFile();
  } finally {
    await file.close();
  }
}

function itemPath(itemId: string): string {
  const parsed = canvasIdentifierSchema.safeParse(itemId);
  if (!parsed.success) throw canvasError('invalid_input', MISSING_ITEM);
  return join(canvasLibraryDir(), parsed.data);
}

async function syncDirectory(path: string): Promise<void> {
  if (process.platform === 'win32') return;
  const directory = await open(path, constants.O_RDONLY);
  try {
    await directory.sync();
  } finally {
    await directory.close();
  }
}

function isCode(error: unknown, code: string): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === code;
}
