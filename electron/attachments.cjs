/** Content-addressed durable attachment objects plus their lifecycle manifest. */

const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const {
  addLiveRef,
  clearReleasedLiveRefs,
  liveCount,
  releaseLiveOwner,
  removeLiveRef,
  trackLiveSave,
} = require('./attachmentLiveRefs.cjs');
const {
  enforceDraftBudget,
  forgetBootRetainedDraft,
  rememberBootRetainedDrafts,
} = require('./attachmentDraftBudget.cjs');
const {
  EXTENSION_BY_FILE_MIME,
  EXTENSION_BY_IMAGE_MIME,
  mimeForExtension,
} = require('./attachmentMime.cjs');
const { fileExtension, sanitizeAttachmentName } = require('./attachmentNames.cjs');

const STORE_DIRECTORY = 'chat-attachments';
const OBJECTS_DIRECTORY = 'objects';
const MANIFEST_FILE = 'attachments.json';
const MANIFEST_VERSION = 1;

const MAX_ATTACHMENT_BYTES = 40 * 1024 * 1024;
const MAX_DATA_URL_BASE64_CHARS = 4 * Math.ceil(MAX_ATTACHMENT_BYTES / 3);
const DEFAULT_RECONCILE_GRACE_MS = 5 * 60 * 1000;

function attachmentStoreDirectory(userData) {
  return path.join(userData, STORE_DIRECTORY);
}

function objectsDirectory(storeDir) {
  return path.join(storeDir, OBJECTS_DIRECTORY);
}

function manifestPath(storeDir) {
  return path.join(storeDir, MANIFEST_FILE);
}

function decodeDataUrl(dataUrl) {
  if (typeof dataUrl !== 'string') throw new Error('Attachment payload must be a data URL string');
  const match = /^data:([^;,]+);base64,(.*)$/s.exec(dataUrl);
  if (!match) throw new Error('Attachment payload is not a base64 data URL');
  if (match[2].length > MAX_DATA_URL_BASE64_CHARS)
    throw new Error('Attachment exceeds the size limit');
  const buffer = Buffer.from(match[2].replace(/\s/g, ''), 'base64');
  if (buffer.length === 0) throw new Error('Attachment payload is empty');
  if (buffer.length > MAX_ATTACHMENT_BYTES) throw new Error('Attachment exceeds the size limit');
  return { mime: match[1], buffer };
}

function decodeImageDataUrl(dataUrl) {
  const { mime, buffer } = decodeDataUrl(dataUrl);
  const ext = EXTENSION_BY_IMAGE_MIME.get(mime);
  if (!ext) {
    throw new Error(
      `Unsupported image type: ${mime} (supported: ${[...EXTENSION_BY_IMAGE_MIME.keys()].join(', ')})`,
    );
  }
  return { mime, ext, buffer };
}

async function ensurePrivateDir(dir) {
  await fsp.mkdir(dir, { recursive: true, mode: 0o700 });
  const stats = await fsp.lstat(dir);
  if (stats.isSymbolicLink() || !stats.isDirectory()) {
    throw new Error(`Refusing to use attachments directory: ${dir} is not a real directory`);
  }
  try {
    await fsp.chmod(dir, 0o700);
  } catch (error) {
    throw new Error(
      `Refusing to use attachments directory: cannot enforce owner-only permissions on ${dir}`,
      { cause: error },
    );
  }
}

async function ensureStoreDirs(storeDir) {
  await ensurePrivateDir(storeDir);
  const objects = objectsDirectory(storeDir);
  await ensurePrivateDir(objects);
  return objects;
}

function emptyManifest() {
  return { version: MANIFEST_VERSION, objects: {} };
}

function validObjectEntry(entry) {
  return (
    entry &&
    typeof entry === 'object' &&
    (entry.state === 'draft' || entry.state === 'sent') &&
    Number.isSafeInteger(entry.refs) &&
    entry.refs >= 0 &&
    (entry.pins === undefined || (Number.isSafeInteger(entry.pins) && entry.pins >= 0)) &&
    typeof entry.mime === 'string' &&
    typeof entry.createdAt === 'number' &&
    typeof entry.lastReferencedAt === 'number' &&
    (entry.name === undefined || typeof entry.name === 'string')
  );
}

function normalizeManifest(value) {
  if (!value || typeof value !== 'object' || value.version !== MANIFEST_VERSION) {
    throw new Error('Attachment manifest has an unsupported version');
  }
  if (!value.objects || typeof value.objects !== 'object' || Array.isArray(value.objects)) {
    throw new Error('Attachment manifest is malformed');
  }
  for (const [name, entry] of Object.entries(value.objects)) {
    if (!validObjectName(name) || !validObjectEntry(entry)) {
      throw new Error('Attachment manifest is malformed');
    }
  }
  return value;
}

async function recoverMissingManifest(storeDir) {
  const manifest = emptyManifest();
  let entries = [];
  try {
    entries = await fsp.readdir(objectsDirectory(storeDir), { withFileTypes: true });
  } catch (error) {
    if (error && error.code === 'ENOENT') return manifest;
    throw error;
  }
  for (const dirent of entries) {
    if (!dirent.isFile() || !validObjectName(dirent.name)) continue;
    const target = path.join(objectsDirectory(storeDir), dirent.name);
    try {
      const [stats, digest] = await Promise.all([fsp.stat(target), hashExistingFile(target)]);
      if (!stats.isFile() || digest !== dirent.name.slice(0, 64)) continue;
      manifest.objects[dirent.name] = {
        state: 'sent',
        refs: 0,
        pins: 1,
        mime: mimeForExtension(path.extname(dirent.name).slice(1)),
        createdAt: stats.mtimeMs,
        lastReferencedAt: stats.mtimeMs,
      };
    } catch {
      continue;
    }
  }
  return manifest;
}

async function readManifest(storeDir) {
  try {
    return normalizeManifest(JSON.parse(await fsp.readFile(manifestPath(storeDir), 'utf8')));
  } catch (error) {
    if (error && error.code === 'ENOENT') return recoverMissingManifest(storeDir);
    throw new Error('Attachment manifest could not be read', { cause: error });
  }
}

async function writeManifest(storeDir, manifest) {
  const target = manifestPath(storeDir);
  const temporary = `${target}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
  await fsp.writeFile(temporary, `${JSON.stringify(manifest)}\n`, { mode: 0o600, flag: 'wx' });
  try {
    await fsp.rename(temporary, target);
  } catch (error) {
    await fsp.rm(temporary, { force: true }).catch(() => undefined);
    throw error;
  }
}

// Store operations are serialized per root so object writes, eviction, and refs stay ordered.
const storeTails = new Map();

function withStoreLock(storeDir, task) {
  const previous = (storeTails.get(storeDir) ?? Promise.resolve()).catch(() => undefined);
  const next = (async () => {
    await previous;
    return task();
  })();
  storeTails.set(storeDir, next);
  const cleanup = () => {
    if (storeTails.get(storeDir) === next) storeTails.delete(storeDir);
  };
  next.then(cleanup, cleanup);
  return next;
}

function validObjectName(name) {
  return /^[0-9a-f]{64}\.[a-z0-9]{1,16}$/.test(name);
}

function objectNameForPath(storeDir, target) {
  if (typeof target !== 'string' || target.length === 0) return null;
  const objects = path.resolve(objectsDirectory(storeDir));
  const resolved = path.resolve(target);
  if (path.dirname(resolved) !== objects) return null;
  const name = path.basename(resolved);
  return validObjectName(name) ? name : null;
}

function hashBuffer(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

async function hashExistingFile(target) {
  const handle = await fsp.open(target, 'r');
  try {
    const stats = await handle.stat();
    if (!stats.isFile()) throw new Error('Attachment object is not a regular file');
    if (stats.size > MAX_ATTACHMENT_BYTES)
      throw new Error('Attachment object exceeds the size limit');
    const buffer = Buffer.alloc(stats.size);
    let offset = 0;
    while (offset < buffer.length) {
      const { bytesRead } = await handle.read(buffer, offset, buffer.length - offset, offset);
      if (bytesRead === 0) throw new Error('Attachment object ended before its reported size');
      offset += bytesRead;
    }
    return hashBuffer(buffer);
  } finally {
    await handle.close();
  }
}

async function removeObjectFile(target) {
  const stats = await fsp.lstat(target).catch((error) => {
    if (error && error.code === 'ENOENT') return null;
    throw error;
  });
  if (stats?.isSymbolicLink()) throw new Error('Refusing to remove a linked attachment object');
  await fsp.rm(target, { force: true });
}

async function writeObjectOnce(objectsDir, name, buffer) {
  const target = path.join(objectsDir, name);
  try {
    await fsp.writeFile(target, buffer, { flag: 'wx', mode: 0o600 });
    return;
  } catch (error) {
    if (!error || error.code !== 'EEXIST') throw error;
  }
  const stats = await fsp.lstat(target);
  if (stats.isSymbolicLink() || !stats.isFile()) {
    throw new Error('Attachment object path is occupied by a non-file');
  }
  if ((await hashExistingFile(target)) !== path.basename(name, path.extname(name))) {
    throw new Error('Attachment object content does not match its content address');
  }
}

function saveObject(storeDir, { mime, ext, buffer, name }, owner = 'unknown') {
  const hash = hashBuffer(buffer);
  const objectName = `${hash}.${ext}`;
  const now = Date.now();
  return trackLiveSave(storeDir, owner, async (ownerState) => {
    const objects = await ensureStoreDirs(storeDir);
    return withStoreLock(storeDir, async () => {
      if (ownerState.retired) throw new Error('Attachment owner is no longer active');
      const manifest = await readManifest(storeDir);
      await writeObjectOnce(objects, objectName, buffer);
      const existing = manifest.objects[objectName];
      manifest.objects[objectName] = {
        state: existing?.state ?? 'draft',
        refs: (existing?.refs ?? 0) + 1,
        pins: existing?.pins ?? (existing?.state === 'sent' ? 1 : 0),
        mime,
        ...(name ? { name } : {}),
        createdAt: existing?.createdAt ?? now,
        lastReferencedAt: now,
      };
      await enforceDraftBudget(storeDir, objects, manifest, objectName);
      await writeManifest(storeDir, manifest);
      addLiveRef(storeDir, objectName, owner);
      return path.join(objects, objectName);
    });
  });
}

async function save(storeDir, dataUrl, owner) {
  const decoded = decodeImageDataUrl(dataUrl);
  return saveObject(storeDir, decoded, owner);
}

async function saveFile(storeDir, { name, dataUrl } = {}, owner) {
  const { mime, buffer } = decodeDataUrl(dataUrl);
  const displayName =
    sanitizeAttachmentName(name) ?? `pasted-file.${EXTENSION_BY_FILE_MIME.get(mime) ?? 'bin'}`;
  return saveObject(
    storeDir,
    {
      mime,
      ext: fileExtension(displayName, mime),
      buffer,
      name: displayName,
    },
    owner,
  );
}

async function attachmentMetadata(storeDir, target) {
  const name = objectNameForPath(storeDir, target);
  if (name === null) return null;
  const manifest = await readManifest(storeDir);
  const entry = manifest.objects[name];
  if (!entry) return null;
  return { ...(entry.name ? { name: entry.name } : {}), mime: entry.mime };
}

function pathCounts(storeDir, targets) {
  if (!Array.isArray(targets)) throw new Error('Attachment paths must be an array');
  const counts = new Map();
  for (const target of targets) {
    const name = objectNameForPath(storeDir, target);
    if (name === null)
      throw new Error('Refusing to use a path outside the attachments object store');
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  return counts;
}

async function commitAttachments(storeDir, targets, owner = 'unknown') {
  const counts = pathCounts(storeDir, targets);
  if (counts.size === 0) return;
  const objects = await ensureStoreDirs(storeDir);
  await withStoreLock(storeDir, async () => {
    for (const name of counts.keys()) {
      const stats = await fsp.stat(path.join(objects, name));
      if (!stats.isFile()) throw new Error('Attachment object is not a regular file');
    }
    const manifest = await readManifest(storeDir);
    const now = Date.now();
    for (const [name, count] of counts) {
      const existing = manifest.objects[name];
      manifest.objects[name] = {
        state: 'sent',
        refs: Math.max(0, (existing?.refs ?? 0) - count),
        pins: (existing?.pins ?? (existing?.state === 'sent' ? 1 : 0)) + count,
        mime: existing?.mime ?? 'application/octet-stream',
        ...(existing?.name ? { name: existing.name } : {}),
        createdAt: existing?.createdAt ?? now,
        lastReferencedAt: now,
      };
    }
    await writeManifest(storeDir, manifest);
    for (const [name, count] of counts) removeLiveRef(storeDir, name, owner, count);
  });
}

async function restoreAttachments(storeDir, targets, owner = 'unknown') {
  const counts = pathCounts(storeDir, targets);
  if (counts.size === 0) return;
  return trackLiveSave(storeDir, owner, async (ownerState) => {
    const objects = await ensureStoreDirs(storeDir);
    await withStoreLock(storeDir, async () => {
      if (ownerState.retired) throw new Error('Attachment owner is no longer active');
      for (const name of counts.keys()) {
        const stats = await fsp.stat(path.join(objects, name));
        if (!stats.isFile()) throw new Error('Attachment object is not a regular file');
      }
      const manifest = await readManifest(storeDir);
      for (const [name, count] of counts) {
        const entry = manifest.objects[name];
        const pins = entry?.pins ?? (entry?.state === 'sent' ? 1 : 0);
        if (!entry || pins < count) {
          throw new Error('Attachment object is not pinned to a queued prompt');
        }
      }
      const now = Date.now();
      for (const [name, count] of counts) {
        const entry = manifest.objects[name];
        entry.pins = (entry.pins ?? (entry.state === 'sent' ? 1 : 0)) - count;
        entry.refs += count;
        entry.state = entry.pins > 0 ? 'sent' : 'draft';
        entry.lastReferencedAt = now;
      }
      await writeManifest(storeDir, manifest);
      for (const [name, count] of counts) {
        for (let index = 0; index < count; index += 1) addLiveRef(storeDir, name, owner);
      }
    });
  });
}

async function releaseAttachments(storeDir, targets) {
  const counts = pathCounts(storeDir, targets);
  if (counts.size === 0) return;
  const objects = await ensureStoreDirs(storeDir);
  await withStoreLock(storeDir, async () => {
    const manifest = await readManifest(storeDir);
    let changed = false;
    const deletedNames = [];
    for (const [name, count] of counts) {
      const entry = manifest.objects[name];
      if (!entry || entry.state !== 'sent') continue;
      entry.pins = Math.max(0, (entry.pins ?? 1) - count);
      changed = true;
      if (entry.pins > 0) continue;
      if (entry.refs > 0) {
        entry.state = 'draft';
        continue;
      }
      delete manifest.objects[name];
      await removeObjectFile(path.join(objects, name));
      deletedNames.push(name);
    }
    if (changed) await writeManifest(storeDir, manifest);
    for (const name of deletedNames) forgetBootRetainedDraft(storeDir, name);
  });
}

async function discard(storeDir, target, owner = 'unknown') {
  const name = objectNameForPath(storeDir, target);
  if (name === null) {
    if (typeof target !== 'string' || target.length === 0) return;
    throw new Error('Refusing to discard a path outside the attachments object store');
  }
  const objects = await ensureStoreDirs(storeDir);
  await withStoreLock(storeDir, async () => {
    const manifest = await readManifest(storeDir);
    const entry = manifest.objects[name];
    if (!entry) {
      await removeObjectFile(path.join(objects, name));
      removeLiveRef(storeDir, name, owner);
      forgetBootRetainedDraft(storeDir, name);
      return;
    }
    entry.refs = Math.max(0, entry.refs - 1);
    entry.lastReferencedAt = Date.now();
    if (entry.state === 'sent' || entry.refs > 0) {
      await writeManifest(storeDir, manifest);
      removeLiveRef(storeDir, name, owner);
      return;
    }
    delete manifest.objects[name];
    await writeManifest(storeDir, manifest);
    await removeObjectFile(path.join(objects, name));
    removeLiveRef(storeDir, name, owner);
    forgetBootRetainedDraft(storeDir, name);
  });
}

async function releaseAttachmentOwner(storeDir, owner) {
  const objects = await ensureStoreDirs(storeDir);
  await withStoreLock(storeDir, async () => {
    const released = releaseLiveOwner(storeDir, owner);
    if (released.size === 0) return;
    const manifest = await readManifest(storeDir);
    let changed = false;
    const deletedNames = [];
    for (const [name, count] of released) {
      const entry = manifest.objects[name];
      if (!entry) continue;
      entry.refs = Math.max(0, entry.refs - count);
      changed = true;
      if (entry.state === 'draft' && entry.refs === 0) {
        delete manifest.objects[name];
        await removeObjectFile(path.join(objects, name));
        deletedNames.push(name);
      }
    }
    if (changed) await writeManifest(storeDir, manifest);
    for (const name of deletedNames) forgetBootRetainedDraft(storeDir, name);
    clearReleasedLiveRefs(storeDir, released, owner);
  });
}

async function reconcileDraftAttachments(
  storeDir,
  retainedPaths,
  { graceMs = DEFAULT_RECONCILE_GRACE_MS, now = Date.now(), sweepKnownDrafts = true } = {},
) {
  if (!Array.isArray(retainedPaths)) throw new Error('Retained attachment paths must be an array');
  const objects = await ensureStoreDirs(storeDir);
  return withStoreLock(storeDir, async () => {
    const manifest = await readManifest(storeDir);
    const retained = new Set();
    for (const target of retainedPaths) {
      const name = objectNameForPath(storeDir, target);
      if (name) retained.add(name);
    }
    const persistedRetained = new Set();
    for (const name of retained) if (manifest.objects[name]) persistedRetained.add(name);
    rememberBootRetainedDrafts(storeDir, persistedRetained);
    let entries = [];
    try {
      entries = await fsp.readdir(objects, { withFileTypes: true });
    } catch (error) {
      if (error && error.code === 'ENOENT') return { deleted: 0 };
      throw error;
    }
    let deleted = 0;
    const deletedNames = [];
    for (const dirent of entries) {
      if (!dirent.isFile() || !validObjectName(dirent.name)) continue;
      const entry = manifest.objects[dirent.name];
      if (entry?.state === 'sent') continue;
      if (retained.has(dirent.name) || liveCount(storeDir, dirent.name) > 0) continue;
      if (entry && !sweepKnownDrafts) continue;
      const target = path.join(objects, dirent.name);
      const stats = await fsp.stat(target);
      const referencedAt = entry?.lastReferencedAt ?? stats.mtimeMs;
      if (now - referencedAt <= graceMs) continue;
      await fsp.rm(target, { force: true });
      delete manifest.objects[dirent.name];
      deletedNames.push(dirent.name);
      deleted += 1;
    }
    await writeManifest(storeDir, manifest);
    for (const name of deletedNames) forgetBootRetainedDraft(storeDir, name);
    return { deleted };
  });
}

module.exports = {
  attachmentStoreDirectory,
  attachmentMetadata,
  commitAttachments,
  discard,
  objectNameForPath,
  reconcileDraftAttachments,
  releaseAttachments,
  restoreAttachments,
  releaseAttachmentOwner,
  save,
  saveFile,
  sanitizeAttachmentName,
};
