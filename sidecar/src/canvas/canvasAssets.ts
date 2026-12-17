import { createHash, createHmac, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, open, readdir, rename, rm } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { z } from 'zod/v3';
import { canvasError, CanvasCommandError, EXPIRED_TURN } from './canvasError.js';
import { sanitiseSvg } from './canvasSvg.js';
import type { OwnedAsset } from '@droidex/protocol';
import { canvasIdentifierSchema } from './schema.js';

const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const MAX_DIMENSION = 8192;
const IMAGE_RECOVERY =
  'Choose a PNG, JPEG, WebP or SVG image under 10 MiB and 8192 pixels per side.';
const DAMAGED_ASSET = 'A saved Canvas image is damaged. Reopen DROIDEX to recover it.';
const MISSING_ASSET = 'A Canvas image this design uses is missing. Replace it and try again.';
const ASSET_REFERENCE = /canvas-asset:([0-9a-f]{64})\b/g;
export const ownedAssetSchema = z
  .object({
    assetId: z.string().regex(/^[0-9a-f]{64}$/),
    mediaType: z.enum(['image/png', 'image/jpeg', 'image/webp', 'image/svg+xml']),
    byteLength: z.number().int().min(1).max(MAX_IMAGE_BYTES),
    width: z.number().int().min(1).max(MAX_DIMENSION),
    height: z.number().int().min(1).max(MAX_DIMENSION),
  })
  .strict();

// Main decodes raster bytes before sending their digest and dimensions over its
// private bridge route; an SVG is markup to main, so it sends the digest alone
// and the size comes from the sanitised SVG. The digest closes the path
// replacement race.
function chosenImage<Owner extends z.ZodRawShape>(owner: Owner) {
  const chosenFile = {
    ...owner,
    filePath: z.string().min(1).max(4096),
    digest: z.string().regex(/^[0-9a-f]{64}$/),
  };
  const dimension = z.number().int().min(1).max(MAX_DIMENSION);
  return z.union([
    z.object({ ...chosenFile, width: dimension, height: dimension }).strict(),
    z.object(chosenFile).strict(),
  ]);
}

export const chosenImageSchema = chosenImage({});
// An import an agent asked for names main's request, so a cancelled one is not saved.
export const canvasImageImportSchema = chosenImage({
  canvasId: canvasIdentifierSchema,
  requestId: z.string().uuid().optional(),
});

export type ChosenImage = z.infer<typeof chosenImageSchema>;
export type CanvasImageImport = z.infer<typeof canvasImageImportSchema>;

/** An owned image's record and the bytes its digest names. */
export interface OwnedImage {
  asset: OwnedAsset;
  bytes: Buffer;
}

/**
 * The sidecar owns the durable copy; only Electron main may call this route.
 * `isWanted` is asked once the bytes are read, and again just before the
 * record that publishes the asset.
 */
export async function importCanvasImage(
  root: string,
  request: CanvasImageImport,
  isWanted: () => boolean = () => true,
): Promise<OwnedAsset> {
  const { asset, bytes } = await readChosenImage(request);
  if (!isWanted()) throw canvasError('scope_expired', EXPIRED_TURN);
  await saveOwnedAsset(root, request.canvasId, asset, bytes, isWanted);
  return asset;
}

/** The bytes main attested, refused unless they are still the file it read; an SVG is kept sanitised. */
export async function readChosenImage(request: ChosenImage): Promise<OwnedImage> {
  if (!isAbsolute(request.filePath))
    throw canvasError('invalid_input', 'Choose an image from your computer first.');

  let bytes: Buffer;
  try {
    const file = await open(request.filePath, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const info = await file.stat();
      if (!info.isFile()) throw canvasError('invalid_input', 'Choose a regular image file.');
      if (info.size < 1 || info.size > MAX_IMAGE_BYTES)
        throw canvasError('invalid_input', IMAGE_RECOVERY);
      bytes = Buffer.alloc(info.size);
      let offset = 0;
      while (offset < bytes.length) {
        const { bytesRead } = await file.read(bytes, offset, bytes.length - offset, offset);
        if (bytesRead === 0)
          throw canvasError('invalid_input', 'The selected image changed. Choose it again.');
        offset += bytesRead;
      }
    } finally {
      await file.close();
    }
  } catch (error) {
    if (error instanceof CanvasCommandError) throw error;
    throw canvasError('invalid_input', 'The selected image could not be read. Choose it again.');
  }

  if (createHash('sha256').update(bytes).digest('hex') !== request.digest)
    throw canvasError('invalid_input', 'The selected image changed. Choose it again.');
  const mediaType = imageMediaType(bytes);
  if ('width' in request) {
    if (!mediaType) throw canvasError('invalid_input', IMAGE_RECOVERY);
    const asset: OwnedAsset = {
      assetId: request.digest,
      mediaType,
      byteLength: bytes.length,
      width: request.width,
      height: request.height,
    };
    return { asset, bytes };
  }
  if (mediaType) throw canvasError('invalid_input', IMAGE_RECOVERY);
  return ownedSvg(bytes);
}

/** An SVG as the canvas keeps it: sanitised, and named by the hash of what is kept. */
function ownedSvg(source: Uint8Array): OwnedImage {
  const svg = sanitiseSvg(source);
  if (svg.bytes.length > MAX_IMAGE_BYTES) throw canvasError('invalid_input', IMAGE_RECOVERY);
  const asset: OwnedAsset = {
    assetId: createHash('sha256').update(svg.bytes).digest('hex'),
    mediaType: 'image/svg+xml',
    byteLength: svg.bytes.length,
    width: svg.width,
    height: svg.height,
  };
  return { asset, bytes: svg.bytes };
}

export async function saveOwnedAsset(
  root: string,
  canvasId: string,
  asset: OwnedAsset,
  bytes: Buffer,
  isWanted?: () => boolean,
): Promise<void> {
  await saveImageIn(join(root, canvasId), asset, bytes, isWanted);
}

/**
 * Content-addressed, immutable storage in `owner`'s `assets` folder, with no
 * links below the profile root. `owner` is a canvas's directory or the kit store's.
 */
export async function saveImageIn(
  owner: string,
  asset: OwnedAsset,
  bytes: Buffer,
  isWanted: () => boolean = () => true,
): Promise<void> {
  const assets = join(owner, 'assets');
  const target = join(assets, asset.assetId);
  const temporary = `${target}.${randomUUID()}.tmp`;
  try {
    const ownerInfo = await lstat(owner);
    if (!ownerInfo.isDirectory() || ownerInfo.isSymbolicLink())
      throw canvasError(
        'storage_failed',
        'Canvas storage is damaged. Reopen DROIDEX to recover it.',
      );
    try {
      await mkdir(assets);
    } catch (error) {
      if (!isCode(error, 'EEXIST')) throw error;
    }
    const assetsInfo = await lstat(assets);
    if (!assetsInfo.isDirectory() || assetsInfo.isSymbolicLink())
      throw canvasError(
        'storage_failed',
        'Canvas storage is damaged. Reopen DROIDEX to recover it.',
      );

    try {
      const existing = await open(target, constants.O_RDONLY | constants.O_NOFOLLOW);
      try {
        const info = await existing.stat();
        if (!info.isFile() || info.size < 1 || info.size > MAX_IMAGE_BYTES)
          throw canvasError('storage_failed', DAMAGED_ASSET);
        if (
          createHash('sha256')
            .update(await existing.readFile())
            .digest('hex') !== asset.assetId
        )
          throw canvasError('storage_failed', DAMAGED_ASSET);
      } finally {
        await existing.close();
      }
    } catch (error) {
      if (!isCode(error, 'ENOENT')) throw error;
      const file = await open(
        temporary,
        constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
        0o600,
      );
      try {
        await file.writeFile(bytes);
        await file.sync();
      } finally {
        await file.close();
      }
      await rename(temporary, target);
    }

    // The image must be linked durably before the record that publishes it, and
    // every path repeats both flushes: an earlier import may have failed either
    // one after its rename, so existing files are not evidence of durability.
    await syncDirectory(assets);
    await saveAssetMetadata(assets, asset, isWanted);
    await syncDirectory(assets);
    await syncDirectory(owner);
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => undefined);
    if (error instanceof CanvasCommandError) throw error;
    throw canvasError(
      'storage_failed',
      'The image could not be saved. Free disk space and try again.',
    );
  }
}

/** A lost import reply is recovered from the canvas's durable asset records. */
export async function listCanvasAssets(root: string, canvasId: string): Promise<OwnedAsset[]> {
  const canvas = join(root, canvasId);
  const directory = join(canvas, 'assets');
  try {
    const canvasInfo = await lstat(canvas);
    if (!canvasInfo.isDirectory() || canvasInfo.isSymbolicLink())
      throw canvasError('storage_failed', DAMAGED_ASSET);
    let directoryInfo;
    try {
      directoryInfo = await lstat(directory);
    } catch (error) {
      if (isCode(error, 'ENOENT')) return [];
      throw error;
    }
    if (!directoryInfo.isDirectory() || directoryInfo.isSymbolicLink())
      throw canvasError('storage_failed', DAMAGED_ASSET);

    const names = await readdir(directory);
    const assets: OwnedAsset[] = [];
    for (const name of names.sort()) {
      if (!/^[0-9a-f]{64}\.json$/.test(name)) continue;
      assets.push((await readImage(directory, name.slice(0, 64))).asset);
    }
    return assets;
  } catch (error) {
    if (error instanceof CanvasCommandError) throw error;
    throw canvasError('storage_failed', DAMAGED_ASSET);
  }
}

/** The asset IDs a design's source refers to, each once. */
export function referencedAssetIds(contents: Iterable<string>): string[] {
  const assetIds = new Set<string>();
  for (const content of contents)
    for (const match of content.matchAll(ASSET_REFERENCE)) assetIds.add(match[1]);
  return [...assetIds];
}

/**
 * One image from `owner`'s `assets` folder, verified against its record and
 * digest. `owner` is a canvas's directory or the kit store's.
 */
export async function readImageIn(owner: string, assetId: string): Promise<OwnedImage> {
  const directory = join(owner, 'assets');
  try {
    for (const path of [owner, directory]) {
      const info = await lstat(path);
      if (!info.isDirectory() || info.isSymbolicLink())
        throw canvasError('storage_failed', DAMAGED_ASSET);
    }
    return await readImage(directory, assetId);
  } catch (error) {
    if (isCode(error, 'ENOENT')) throw canvasError('not_found', MISSING_ASSET);
    if (error instanceof CanvasCommandError) throw error;
    throw canvasError('storage_failed', DAMAGED_ASSET);
  }
}

async function readImage(directory: string, assetId: string): Promise<OwnedImage> {
  const asset = await readAssetMetadata(join(directory, `${assetId}.json`), assetId);
  const image = await open(join(directory, assetId), constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const info = await image.stat();
    if (!info.isFile() || info.size !== asset.byteLength)
      throw canvasError('storage_failed', DAMAGED_ASSET);
    const bytes = await image.readFile();
    if (createHash('sha256').update(bytes).digest('hex') !== assetId)
      throw canvasError('storage_failed', DAMAGED_ASSET);
    return { asset, bytes };
  } finally {
    await image.close();
  }
}

async function saveAssetMetadata(
  directory: string,
  asset: OwnedAsset,
  isWanted: () => boolean,
): Promise<void> {
  const target = join(directory, `${asset.assetId}.json`);
  try {
    const existing = await readAssetMetadata(target, asset.assetId);
    if (JSON.stringify(existing) !== JSON.stringify(asset))
      throw canvasError('storage_failed', DAMAGED_ASSET);
    return;
  } catch (error) {
    if (!isCode(error, 'ENOENT')) throw error;
  }

  const temporary = `${target}.${randomUUID()}.tmp`;
  try {
    const file = await open(
      temporary,
      constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
      0o600,
    );
    try {
      await file.writeFile(`${JSON.stringify(asset)}\n`);
      await file.sync();
    } finally {
      await file.close();
    }
    if (!isWanted()) throw canvasError('scope_expired', EXPIRED_TURN);
    await rename(temporary, target);
  } finally {
    await rm(temporary, { force: true }).catch(() => undefined);
  }
}

async function readAssetMetadata(path: string, assetId: string): Promise<OwnedAsset> {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const info = await file.stat();
    if (!info.isFile() || info.size < 1 || info.size > 512)
      throw canvasError('storage_failed', DAMAGED_ASSET);
    const parsed = ownedAssetSchema.safeParse(JSON.parse(await file.readFile('utf8')));
    if (!parsed.success || parsed.data.assetId !== assetId)
      throw canvasError('storage_failed', DAMAGED_ASSET);
    return parsed.data;
  } catch (error) {
    if (error instanceof CanvasCommandError) throw error;
    throw canvasError('storage_failed', DAMAGED_ASSET);
  } finally {
    await file.close();
  }
}

async function syncDirectory(directory: string): Promise<void> {
  if (process.platform === 'win32') return;
  const handle = await open(directory, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

function isCode(error: unknown, code: string): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === code;
}

export function imageMediaType(
  bytes: Uint8Array,
): 'image/png' | 'image/jpeg' | 'image/webp' | null {
  if (
    bytes.length >= 8 &&
    Buffer.from(bytes.subarray(0, 8)).equals(Buffer.from('89504e470d0a1a0a', 'hex'))
  )
    return 'image/png';
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff)
    return 'image/jpeg';
  if (
    bytes.length >= 12 &&
    Buffer.from(bytes.subarray(0, 4)).toString() === 'RIFF' &&
    Buffer.from(bytes.subarray(8, 12)).toString() === 'WEBP'
  )
    return 'image/webp';
  return null;
}

/** Rewrites only canonical owned references into exact, signed host URLs. */
export function resolveCanvasAssetReferences(
  html: string,
  canvasId: string,
  secret: string,
): string {
  return html.replace(ASSET_REFERENCE, (_reference, assetId: string) => {
    const signature = createHmac('sha256', secret).update(`${canvasId}\0${assetId}`).digest('hex');
    return `droidex-canvas-preview://preview/asset/${canvasId}/${assetId}?sig=${signature}`;
  });
}
