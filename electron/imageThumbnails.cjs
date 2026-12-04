/**
 * Cached raster derivatives behind droidex-img. SVG stays vector and formats
 * the canvas backend cannot decode fall back to the original response; a thumb
 * is an optimization, never a new display requirement.
 *
 * Kept free of require('electron') so it can be unit-tested under plain Node.
 */

const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const localImages = require('./localImages.cjs');
const { assertImageDimensions, withinImageBounds } = require('./imageDimensionProbe.cjs');

function cacheKeyForBuffer(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

async function ensureCacheDir(cacheDir) {
  await fsp.mkdir(cacheDir, { recursive: true, mode: 0o700 });
  const stats = await fsp.lstat(cacheDir);
  if (stats.isSymbolicLink() || !stats.isDirectory()) {
    throw new Error('Image thumbnail cache is not a real directory');
  }
  await fsp.chmod(cacheDir, 0o700);
}

async function writeCacheAtomic(target, data) {
  const temporary = `${target}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
  try {
    await fsp.writeFile(temporary, data, { flag: 'wx', mode: 0o600 });
    await fsp.rename(temporary, target);
  } catch (error) {
    await fsp.rm(temporary, { force: true }).catch(() => undefined);
    throw error;
  }
}

async function decodeAndResize(data, mime, width) {
  try {
    assertImageDimensions(data, mime);
  } catch {
    return null;
  }
  const { createCanvas, loadImage } = require('@napi-rs/canvas');
  const decoded = await loadImage(data);
  if (
    !Number.isSafeInteger(decoded.width) ||
    !Number.isSafeInteger(decoded.height) ||
    !withinImageBounds({ width: decoded.width, height: decoded.height })
  )
    return null;
  if (decoded.width <= width) return null;
  const height = Math.max(1, Math.round((decoded.height * width) / decoded.width));
  const canvas = createCanvas(width, height);
  const context = canvas.getContext('2d');
  context.drawImage(decoded, 0, 0, width, height);
  return canvas.toBuffer('image/png');
}

const inFlight = new Map();

async function generateThumbnail({ target, data, mime, width, cacheDir }) {
  const resized = await decodeAndResize(data, mime, width);
  if (resized === null) return null;
  await writeCacheAtomic(target, resized);
  await enforceCacheBudget(cacheDir);
  return resized;
}

const MAX_CACHE_BYTES = 128 * 1024 * 1024;

async function enforceCacheBudget(cacheDir) {
  const entries = await fsp.readdir(cacheDir, { withFileTypes: true });
  const rows = [];
  let total = 0;
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith('.png')) continue;
    const target = path.join(cacheDir, entry.name);
    try {
      const stats = await fsp.stat(target);
      rows.push({ target, size: stats.size, modifiedAt: stats.mtimeMs });
      total += stats.size;
    } catch {
      // A concurrent replacement does not block eviction.
    }
  }
  rows.sort((a, b) => a.modifiedAt - b.modifiedAt);
  for (const row of rows) {
    if (total <= MAX_CACHE_BYTES) break;
    await fsp.rm(row.target, { force: true });
    total -= row.size;
  }
}

/**
 * Returns a cached PNG derivative, generating it at most once per key. Null
 * means the caller should serve the original (vector, already small, or an
 * unsupported/corrupt raster).
 */
async function thumbnailForImage({ filePath, mime, data, width, cacheDir, immutableHash = null }) {
  if ((width !== 128 && width !== 512) || mime === 'image/svg+xml') return null;
  try {
    await ensureCacheDir(cacheDir);
    const stats = await fsp.stat(filePath);
    if (!stats.isFile()) return null;
    const key = immutableHash ?? cacheKeyForBuffer(data);
    const target = path.join(cacheDir, `${key}-w${String(width)}.png`);
    try {
      const cached = await fsp.readFile(target);
      if (cached.length > 0) return { mime: 'image/png', data: cached };
    } catch (error) {
      if (!error || error.code !== 'ENOENT') throw error;
    }
    let task = inFlight.get(target);
    if (!task) {
      task = generateThumbnail({ target, data, mime, width, cacheDir }).finally(() => {
        if (inFlight.get(target) === task) inFlight.delete(target);
      });
      inFlight.set(target, task);
    }
    const generated = await task;
    return generated === null ? null : { mime: 'image/png', data: generated };
  } catch {
    return null;
  }
}

/**
 * Reads the original within the caller's cap, then substitutes a derivative
 * when the URL asks for one. `immutableHash` is the content address for owned
 * attachment objects; mutable files use the hash of their current bytes.
 */
async function readImageForRequest(
  requestUrl,
  { cacheDir, immutableHashForPath, maxBytes, sourceMaxBytes = maxBytes },
) {
  const filePath = localImages.localImageRequestPath(requestUrl);
  const width = localImages.localImageRequestWidth(requestUrl);
  const original = await localImages.readLocalImage(filePath, {
    maxBytes: width === null ? maxBytes : sourceMaxBytes,
  });
  const immutableHash = immutableHashForPath(filePath);
  if (width !== null) {
    const thumbnail = await thumbnailForImage({
      filePath,
      mime: original.mime,
      data: original.data,
      width,
      cacheDir,
      immutableHash,
    });
    if (thumbnail) return { ...thumbnail, immutable: immutableHash !== null, thumbnail: true };
  }
  if (original.data.length > maxBytes) throw new Error('Image exceeds the size limit');
  return { ...original, immutable: immutableHash !== null, thumbnail: false };
}

module.exports = { readImageForRequest, thumbnailForImage };
