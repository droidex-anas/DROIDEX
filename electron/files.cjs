/**
 * Secure root-bound Files-domain backend helpers.
 *
 * Every operation takes a canonical session root plus a relative path and
 * refuses to follow absolute paths, traversal segments, out-of-root targets,
 * or symlink escapes. The resolved target must additionally be a regular file
 * (or directory for listDirectory) before any bytes are read.
 *
 * This module is intentionally free of `require('electron')` at module load
 * so it can be unit-tested under plain Node. Callers in the main process
 * (electron/filesIpc.cjs) inject the Electron `shell` object when wiring up the
 * `openDefault` / `revealInFolder` IPC handlers, which keeps these helpers
 * deterministic and testable.
 *
 * Exported contract (consumed by the renderer via IPC):
 *   listDirectory(rootDir, relativePath?, options?) -> Promise<DirectoryListing>
 *   readPreview(rootDir, relativePath, options?)    -> Promise<FilePreviewPayload>
 *   readExcerpt(filePath)                           -> Promise<string | null>
 *   writeDocument(rootDir, relativePath, change)    -> Promise<void>
 *   openDefault(rootDir, relativePath, shell)       -> Promise<OpenResult>
 *   revealInFolder(rootDir, relativePath, shell)    -> Promise<OpenResult>
 *   classifyByName(name)                             -> FilePreviewPayload['category']
 */

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { resolveWithin } = require('./filesPathSecurity.cjs');

const LISTING_CAP_DEFAULT = 1000;
const LISTING_CAP_MAX = 5000;
const TEXT_PREVIEW_CAP_BYTES = 5 * 1024 * 1024; // 5 MiB
const TEXT_EXCERPT_BYTES = 4 * 1024;
const BINARY_PREVIEW_CAP_BYTES = 25 * 1024 * 1024; // 25 MiB
// The player decodes a recording as it plays, so it can be larger than a file
// the renderer has to parse whole.
const MEDIA_PREVIEW_CAP_BYTES = 100 * 1024 * 1024; // 100 MiB
// Number of leading bytes inspected to detect misclassified binary content
// masquerading as text (e.g. NUL bytes from a `.json` that is actually a
// packed binary). Reading the whole file first would defeat the size cap.
const TEXT_BINARY_PROBE_BYTES = 8192;

const TEXT_EXTENSIONS = new Set([
  'txt',
  'text',
  'log',
  'md',
  'markdown',
  'mdx',
  'json',
  'json5',
  'jsonc',
  'csv',
  'tsv',
  'yaml',
  'yml',
  'xml',
  'html',
  'htm',
  'xhtml',
  'css',
  'scss',
  'sass',
  'less',
  'styl',
  'js',
  'mjs',
  'cjs',
  'ts',
  'tsx',
  'jsx',
  'py',
  'pyi',
  'rb',
  'php',
  'go',
  'rs',
  'c',
  'h',
  'cc',
  'cpp',
  'hpp',
  'cs',
  'java',
  'kt',
  'swift',
  'sh',
  'bash',
  'zsh',
  'fish',
  'ps1',
  'lua',
  'pl',
  'r',
  'scala',
  'clj',
  'cljs',
  'ex',
  'exs',
  'erl',
  'hs',
  'ml',
  'mli',
  'fs',
  'fsi',
  'vim',
  'toml',
  'ini',
  'cfg',
  'conf',
  'config',
  'properties',
  'env',
  'editorconfig',
  'sql',
  'graphql',
  'gql',
  'diff',
  'patch',
]);

const TEXT_FILENAMES = new Set([
  'dockerfile',
  'makefile',
  'rakefile',
  'gemfile',
  'procfile',
  'babelrc',
  'eslintrc',
  'prettierrc',
  'gitignore',
  'gitattributes',
  'npmrc',
  'yarnrc',
  'nvmrc',
  'bashrc',
  'zshrc',
  'profile',
]);

const IMAGE_EXTENSIONS = new Set([
  'png',
  'jpg',
  'jpeg',
  'gif',
  'webp',
  'bmp',
  'avif',
  'ico',
  'svg',
]);
const PDF_EXTENSIONS = new Set(['pdf']);
const DOCX_EXTENSIONS = new Set(['docx']);
// The types Chromium plays; any other opens outside the app.
const VIDEO_EXTENSIONS = new Set(['mp4', 'm4v', 'mov', 'webm', 'ogv']);
const AUDIO_EXTENSIONS = new Set(['mp3', 'wav', 'm4a', 'aac', 'ogg', 'oga', 'opus', 'flac']);
const XLSX_EXTENSIONS = new Set(['xlsx']);

function extensionOf(name) {
  const lower = String(name).toLowerCase();
  const base = lower.split(/[\\/]/).pop() ?? lower;
  if (TEXT_FILENAMES.has(base)) return base;
  const dot = base.lastIndexOf('.');
  if (dot <= 0) {
    // No extension. For dotfiles such as ".gitignore", strip the leading dot
    // so TEXT_FILENAMES can match "gitignore" without storing the dot.
    return base.startsWith('.') ? base.slice(1) : base;
  }
  return base.slice(dot + 1);
}

function classifyByName(name) {
  const ext = extensionOf(name);
  if (TEXT_EXTENSIONS.has(ext) || TEXT_FILENAMES.has(ext)) return 'text';
  if (IMAGE_EXTENSIONS.has(ext)) return 'image';
  if (PDF_EXTENSIONS.has(ext)) return 'pdf';
  if (DOCX_EXTENSIONS.has(ext)) return 'docx';
  if (XLSX_EXTENSIONS.has(ext)) return 'xlsx';
  if (VIDEO_EXTENSIONS.has(ext)) return 'video';
  if (AUDIO_EXTENSIONS.has(ext)) return 'audio';
  return 'external';
}

function previewSizeCap(category) {
  if (category === 'text') return TEXT_PREVIEW_CAP_BYTES;
  if (category === 'video' || category === 'audio') return MEDIA_PREVIEW_CAP_BYTES;
  return BINARY_PREVIEW_CAP_BYTES;
}

function compareEntries(a, b) {
  if (a.kind !== b.kind) return a.kind === 'directory' ? -1 : 1;
  return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
}

/**
 * Non-recursive directory listing.
 *
 * Returns folders-first, alphabetical entries capped at `options.cap`
 * (default 1000, hard-clamped to LISTING_CAP_MAX). Each entry carries its
 * name and kind. The payload reports whether the cap truncated the result so
 * the UI can warn the user.
 */
async function listDirectory(rootDir, relativePath, options = {}) {
  const cap = clampCap(options.cap);
  const resolved = await resolveWithin(rootDir, relativePath);
  const stat = await fsp.lstat(resolved.target);
  if (!stat.isDirectory()) {
    const err = new Error('not a directory');
    err.code = 'ENOTDIR';
    throw err;
  }
  let dirents;
  try {
    dirents = await fsp.readdir(resolved.target, { withFileTypes: true });
  } catch (err) {
    if (err.code === 'EACCES' || err.code === 'EPERM') {
      return {
        root: resolved.root,
        relative: resolved.relative,
        entries: [],
        totalSeen: 0,
        capped: false,
        permissionDenied: true,
      };
    }
    throw err;
  }
  const entries = [];
  let totalSeen = 0;
  let capped = false;
  for (const dirent of dirents) {
    // Skip socket / FIFO / device / unknown node types entirely; only files
    // and directories are meaningful in the Files tab.
    if (!dirent.isDirectory() && !dirent.isFile()) continue;
    totalSeen += 1;
    if (entries.length >= cap) {
      capped = true;
      continue;
    }
    entries.push({
      name: dirent.name,
      kind: dirent.isDirectory() ? 'directory' : 'file',
    });
  }
  entries.sort(compareEntries);
  return {
    root: resolved.root,
    relative: resolved.relative,
    entries,
    totalSeen,
    capped,
    permissionDenied: false,
  };
}

function clampCap(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return LISTING_CAP_DEFAULT;
  return Math.min(Math.floor(n), LISTING_CAP_MAX);
}

async function readExactBytes(handle, length) {
  const buffer = Buffer.alloc(length);
  let offset = 0;
  while (offset < length) {
    const { bytesRead } = await handle.read(buffer, offset, length - offset, offset);
    if (bytesRead === 0) break;
    offset += bytesRead;
  }
  if (offset !== length) {
    throw new Error('file changed during preview');
  }
  return buffer;
}

// Opens the target without following a final symlink and confirms the open
// handle is a regular file that still sits at that path, so a swap between
// resolution and open cannot redirect the read or the launch.
async function openRegularFile(target, changedMessage) {
  const noFollow = process.platform === 'win32' ? 0 : fs.constants.O_NOFOLLOW;
  const handle = await fsp.open(target, fs.constants.O_RDONLY | noFollow);
  try {
    const stat = await handle.stat();
    if (!stat.isFile()) {
      const err = new Error('not a file');
      err.code = 'EINVAL';
      throw err;
    }
    const pathStat = await fsp.lstat(target);
    if (stat.dev !== pathStat.dev || stat.ino !== pathStat.ino) {
      throw new Error(changedMessage);
    }
    return { handle, stat };
  } catch (error) {
    await handle.close();
    throw error;
  }
}

/**
 * Reads a preview payload for a single file under the session root.
 *
 * Behaviour by category:
 *   - text:  returns `{ text }` decoded as UTF-8, capped at TEXT_PREVIEW_CAP_BYTES.
 *   - image/pdf/docx/xlsx: returns `{ data: Buffer }` capped at BINARY_PREVIEW_CAP_BYTES.
 *   - video/audio: returns `{ data: Buffer }` capped at MEDIA_PREVIEW_CAP_BYTES.
 *   - external: no payload is read; the UI should fall back to opening the file
 *     in its OS default application. Returning early avoids hauling large
 *     macro-enabled or legacy payloads through IPC.
 *
 * Files larger than the category cap return `{ oversize: true }` with metadata
 * and no payload, so the UI can prompt the user to open externally rather than
 * silently truncating.
 */
async function readPreview(rootDir, relativePath, { maxBytes = Infinity } = {}) {
  const resolved = await resolveWithin(rootDir, relativePath);
  const { handle, stat } = await openRegularFile(resolved.target, 'file changed during preview');
  try {
    const name = path.basename(resolved.target);
    const category = classifyByName(name);
    const totalSize = stat.size;
    const sizeCapBytes = Math.min(previewSizeCap(category), maxBytes);

    if (category === 'external') {
      return {
        category,
        totalSize,
        ctimeMs: stat.ctimeMs,
        sizeCapBytes,
        previewable: false,
        reason: 'external-fallback',
        path: { root: resolved.root, relative: resolved.relative },
      };
    }

    if (totalSize > sizeCapBytes) {
      return {
        category,
        totalSize,
        ctimeMs: stat.ctimeMs,
        sizeCapBytes,
        previewable: true,
        oversize: true,
        path: { root: resolved.root, relative: resolved.relative },
      };
    }

    const buffer = await readExactBytes(handle, totalSize);
    if (category === 'text') {
      if (containsBinaryProbe(buffer)) {
        return {
          category: 'external',
          totalSize,
          ctimeMs: stat.ctimeMs,
          sizeCapBytes: BINARY_PREVIEW_CAP_BYTES,
          previewable: false,
          reason: 'binary-in-text-extension',
          path: { root: resolved.root, relative: resolved.relative },
        };
      }
      return {
        category: 'text',
        totalSize,
        ctimeMs: stat.ctimeMs,
        sizeCapBytes,
        previewable: true,
        encoding: 'utf8',
        text: buffer.toString('utf8'),
        path: { root: resolved.root, relative: resolved.relative },
      };
    }
    return {
      category,
      totalSize,
      ctimeMs: stat.ctimeMs,
      sizeCapBytes,
      previewable: true,
      encoding: 'binary',
      data: buffer,
      path: { root: resolved.root, relative: resolved.relative },
    };
  } finally {
    await handle.close();
  }
}

/** How a text file begins, for a card that shows no more than that; null when it is not text. */
async function readExcerpt(filePath) {
  const { handle, stat } = await openRegularFile(
    await fsp.realpath(filePath),
    'file changed during preview',
  );
  try {
    const buffer = await readExactBytes(handle, Math.min(stat.size, TEXT_EXCERPT_BYTES));
    return containsBinaryProbe(buffer) ? null : buffer.toString('utf8');
  } finally {
    await handle.close();
  }
}

function containsBinaryProbe(buffer) {
  const len = Math.min(buffer.length, TEXT_BINARY_PROBE_BYTES);
  for (let i = 0; i < len; i += 1) {
    if (buffer[i] === 0) return true;
  }
  return false;
}

const DOCUMENT_EXTENSIONS = new Set(['.md', '.markdown', '.mdx']);

/**
 * Saves an edited Markdown file, only while it still holds the exact text the
 * edit started from, so an agent's or an editor's newer copy is never lost.
 * The new text is written beside the file and renamed over it: a crash leaves
 * the old copy or the new one, never part of either.
 */
async function writeDocument(rootDir, relativePath, { expected, text }) {
  if (typeof expected !== 'string' || typeof text !== 'string') {
    throw new Error('expected and text must be strings');
  }
  const { target } = await resolveWithin(rootDir, relativePath);
  if (!DOCUMENT_EXTENSIONS.has(path.extname(target).toLowerCase())) {
    throw new Error('Only Markdown files can be edited here.');
  }
  const next = Buffer.from(text, 'utf8');
  if (next.length > TEXT_PREVIEW_CAP_BYTES) throw new Error('This file is too large to save.');
  // The rename below would replace a read-only file, so ask for the file itself.
  await fsp.access(target, fs.constants.W_OK);
  const { handle, stat } = await openRegularFile(target, 'file changed before save');
  const before = Buffer.from(expected, 'utf8');
  let unchanged;
  try {
    unchanged =
      stat.size === before.length && (await readExactBytes(handle, stat.size)).equals(before);
  } finally {
    await handle.close();
  }
  if (!unchanged) {
    throw new Error('This file changed after you opened it.');
  }
  const draft = path.join(path.dirname(target), `.${crypto.randomUUID()}.tmp`);
  try {
    const output = await fsp.open(draft, 'wx', stat.mode);
    try {
      await output.writeFile(next);
      // The mode given to open is narrowed by the umask.
      await output.chmod(stat.mode);
      await output.sync();
    } finally {
      await output.close();
    }
    const latest = await fsp.lstat(target);
    if (latest.ino !== stat.ino || latest.mtimeMs !== stat.mtimeMs || latest.size !== stat.size) {
      throw new Error('This file changed after you opened it.');
    }
    await fsp.rename(draft, target);
  } finally {
    await fsp.rm(draft, { force: true });
  }
}

/**
 * Opens a file in the OS default application. The Electron `shell` object is
 * injected by the caller so this function remains testable without Electron.
 * `shell` is expected to expose `openPath(target) -> Promise<string>` (an
 * empty string on success, per Electron's contract).
 */
async function openDefault(rootDir, relativePath, shell) {
  const resolved = await resolveWithin(rootDir, relativePath);
  const openPath = shell?.openPath;
  if (typeof openPath !== 'function') {
    throw new Error('shell.openPath is required');
  }
  const { handle } = await openRegularFile(resolved.target, 'file changed before open');
  try {
    const openError = await openPath(resolved.target);
    if (typeof openError === 'string' && openError !== '') {
      throw new Error(openError);
    }
  } finally {
    await handle.close();
  }
  return { opened: true, target: resolved.target, root: resolved.root };
}

/**
 * Reveals a file in the platform file manager (Finder / Explorer / etc.).
 * `shell.showItemInFolder(target)` is synchronous in Electron and returns
 * void; we still `await` it so test doubles can be async.
 */
async function revealInFolder(rootDir, relativePath, shell) {
  const resolved = await resolveWithin(rootDir, relativePath);
  // Allow reveal on directories too: selecting a folder in Finder is a normal
  // Files-tab interaction. We only require the path to exist.
  const showItem = shell?.showItemInFolder;
  if (typeof showItem !== 'function') {
    throw new Error('shell.showItemInFolder is required');
  }
  await showItem(resolved.target);
  return { revealed: true, target: resolved.target, root: resolved.root };
}

module.exports = {
  listDirectory,
  readExcerpt,
  readPreview,
  writeDocument,
  openDefault,
  revealInFolder,
  classifyByName,
  // constants (also useful to consumers / tests)
  LISTING_CAP_MAX,
  TEXT_PREVIEW_CAP_BYTES,
};
