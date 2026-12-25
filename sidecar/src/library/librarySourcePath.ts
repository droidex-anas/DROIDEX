import {
  closeSync,
  constants as fsConstants,
  fstatSync,
  lstatSync,
  openSync,
  readlinkSync,
  readSync,
  realpathSync,
  statSync,
} from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { MAX_ARTIFACT_FILE_BYTES } from './libraryCapture.js';

type LibraryAuthorizationErrorCode =
  | 'foreign-destination'
  | 'stale-version'
  | 'conflict'
  | 'outside-root'
  | 'invalid-destination';

export class LibraryAuthorizationError extends Error {
  constructor(
    readonly code: LibraryAuthorizationErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'LibraryAuthorizationError';
  }
}

// macOS <sys/fcntl.h> O_NOFOLLOW_ANY: atomically rejects symlinks in any path
// component during open(). Must not be combined with O_NOFOLLOW (returns EINVAL).
const DARWIN_O_NOFOLLOW_ANY = 0x20000000;

export const URL_SCHEME_PATTERN = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//;

export const CASE_INSENSITIVE_PATHS = process.platform === 'darwin' || process.platform === 'win32';

export interface FileIdentity {
  dev: number;
  ino: number;
}

function nativeRealpath(targetPath: string): string {
  return typeof realpathSync.native === 'function'
    ? realpathSync.native(targetPath)
    : realpathSync(targetPath);
}

export function statFileIdentity(targetPath: string): FileIdentity | undefined {
  try {
    const stat = statSync(targetPath);
    return { dev: stat.dev, ino: stat.ino };
  } catch {
    return undefined;
  }
}

export function pathsMatch(a: string, b: string): boolean {
  if (a === b) return true;
  return CASE_INSENSITIVE_PATHS && a.toLowerCase() === b.toLowerCase();
}

export function realOrResolved(path: string): string {
  const abs = resolve(path);
  try {
    return nativeRealpath(abs);
  } catch {
    const trailing: string[] = [];
    let cursor = abs;
    for (;;) {
      const parent = dirname(cursor);
      if (parent === cursor) return abs;
      trailing.unshift(basename(cursor));
      cursor = parent;
      try {
        return join(nativeRealpath(cursor), ...trailing);
      } catch {
        // Keep walking up to the nearest existing ancestor.
      }
    }
  }
}

function isWithinRoot(target: string, root: string): boolean {
  const rel = relative(root, target);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

function assertNoSymlinkSegments(targetPath: string, rootPath: string): void {
  const rel = relative(rootPath, targetPath);
  if (rel.startsWith('..') || isAbsolute(rel)) {
    throw new LibraryAuthorizationError(
      'outside-root',
      'Access denied: artifact source path escaped allowed root.',
    );
  }
  let cursor = rootPath;
  if (lstatSync(cursor).isSymbolicLink()) {
    throw new LibraryAuthorizationError(
      'outside-root',
      'Access denied: allowed root cannot be a symbolic link.',
    );
  }
  if (!rel) return;
  for (const segment of rel.split(sep).filter(Boolean)) {
    cursor = join(cursor, segment);
    if (lstatSync(cursor).isSymbolicLink()) {
      throw new LibraryAuthorizationError(
        'outside-root',
        'Access denied: artifact source path traverses a symbolic link.',
      );
    }
  }
}

function readBoundedFd(fd: number, expectedSize: number): Buffer {
  const initialCap = Math.min(Math.max(expectedSize, 4096), MAX_ARTIFACT_FILE_BYTES);
  const chunks: Buffer[] = [];
  let total = 0;
  let chunkSize = Math.min(64 * 1024, initialCap + 1);
  for (;;) {
    const remaining = MAX_ARTIFACT_FILE_BYTES - total + 1;
    const buf = Buffer.allocUnsafe(Math.min(chunkSize, remaining));
    const n = readSync(fd, buf, 0, buf.length, null);
    if (n === 0) break;
    total += n;
    if (total > MAX_ARTIFACT_FILE_BYTES) {
      throw new Error(
        `File exceeds the ${String(Math.round(MAX_ARTIFACT_FILE_BYTES / (1024 * 1024)))} MB Library artifact limit.`,
      );
    }
    chunks.push(buf.subarray(0, n));
    chunkSize = 64 * 1024;
  }
  const firstChunk = chunks.at(0);
  return chunks.length === 1 && firstChunk !== undefined
    ? firstChunk
    : Buffer.concat(chunks, total);
}

/**
 * Validates that rawPath stays inside an allowed session root and, when bytes
 * are needed, opens and reads from a single symlink-hardened file descriptor
 * (O_NOFOLLOW_ANY on macOS, /proc/self/fd kernel path verification on Linux,
 * plus inode/segment checks) so parent-directory races cannot escape the root.
 */
export function resolveAndReadAllowedArtifactPath(
  rawPath: string,
  allowedRoots: readonly string[],
  readFileBytes: boolean,
): { sourcePath: string; bytes?: Buffer; fileIdentity?: FileIdentity } {
  if (URL_SCHEME_PATTERN.test(rawPath)) {
    throw new LibraryAuthorizationError(
      'outside-root',
      'artifact_save path must be a local file path.',
    );
  }
  const normalizedRoots = allowedRoots
    .map((root) => root.trim())
    .filter(Boolean)
    .map((root) => realOrResolved(root));
  if (normalizedRoots.length === 0) {
    throw new LibraryAuthorizationError(
      'outside-root',
      'Cannot access files by path without a session workspace or DROIDEX_OUTPUTS folder. Pass content directly instead.',
    );
  }

  const absTarget = resolve(rawPath);
  if (!readFileBytes) {
    const resolvedTarget = realOrResolved(absTarget);
    if (!normalizedRoots.some((root) => isWithinRoot(resolvedTarget, root))) {
      throw new LibraryAuthorizationError(
        'outside-root',
        'Access denied: artifact_save path must stay inside the session workspace or DROIDEX_OUTPUTS folder.',
      );
    }
    const fileIdentity = statFileIdentity(resolvedTarget);
    return {
      sourcePath: resolvedTarget,
      ...(fileIdentity ? { fileIdentity } : {}),
    };
  }

  let resolvedTarget: string;
  try {
    resolvedTarget = nativeRealpath(absTarget);
  } catch {
    throw new Error('Artifact source path does not exist or cannot be accessed.');
  }
  const matchedRoot = normalizedRoots.find((root) => isWithinRoot(resolvedTarget, root));
  if (!matchedRoot) {
    throw new LibraryAuthorizationError(
      'outside-root',
      'Access denied: artifact_save path must stay inside the session workspace or DROIDEX_OUTPUTS folder.',
    );
  }

  const openFlags =
    process.platform === 'darwin'
      ? fsConstants.O_RDONLY | fsConstants.O_NONBLOCK | DARWIN_O_NOFOLLOW_ANY
      : fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW | fsConstants.O_NONBLOCK;

  let fd: number;
  try {
    fd = openSync(resolvedTarget, openFlags);
  } catch {
    throw new LibraryAuthorizationError(
      'outside-root',
      'Access denied: artifact source path changed or could not be opened safely.',
    );
  }

  try {
    const fdStat = fstatSync(fd);
    if (!fdStat.isFile()) {
      throw new Error('Artifact source path must be a regular file.');
    }
    if (fdStat.size > MAX_ARTIFACT_FILE_BYTES) {
      throw new Error(
        `File exceeds the ${String(Math.round(MAX_ARTIFACT_FILE_BYTES / (1024 * 1024)))} MB Library artifact limit.`,
      );
    }

    if (process.platform === 'linux') {
      // On Linux, /proc/self/fd/<fd> resolves directly from the kernel struct file's
      // dentry, defeating parent-directory symlink swaps even if reverted after open().
      let fdPath: string;
      try {
        fdPath = readlinkSync(`/proc/self/fd/${String(fd)}`);
      } catch {
        throw new LibraryAuthorizationError(
          'outside-root',
          'Access denied: could not verify opened artifact descriptor path.',
        );
      }
      if (fdPath.endsWith(' (deleted)') || !isWithinRoot(fdPath, matchedRoot)) {
        throw new LibraryAuthorizationError(
          'outside-root',
          'Access denied: opened artifact path escaped the allowed root.',
        );
      }
    } else if (process.platform !== 'darwin') {
      assertNoSymlinkSegments(resolvedTarget, matchedRoot);
    }

    // Re-verify the opened descriptor's inode still resides inside the allowed root.
    let verifiedPath: string;
    let verifiedStat: ReturnType<typeof lstatSync>;
    try {
      verifiedPath = nativeRealpath(resolvedTarget);
      verifiedStat = lstatSync(verifiedPath);
    } catch {
      throw new LibraryAuthorizationError(
        'outside-root',
        'Access denied: artifact source path changed during validation.',
      );
    }
    if (
      !isWithinRoot(verifiedPath, matchedRoot) ||
      verifiedStat.dev !== fdStat.dev ||
      verifiedStat.ino !== fdStat.ino
    ) {
      throw new LibraryAuthorizationError(
        'outside-root',
        'Access denied: artifact source path changed during validation.',
      );
    }
    const bytes = readBoundedFd(fd, fdStat.size);
    return {
      sourcePath: verifiedPath,
      bytes,
      fileIdentity: { dev: fdStat.dev, ino: fdStat.ino },
    };
  } finally {
    closeSync(fd);
  }
}
