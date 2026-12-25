import { isUtf8 } from 'node:buffer';
import { createHash, randomUUID } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { extname, join, resolve } from 'node:path';
import type { ArtifactKind } from '@droidex/protocol';

const MIME_BY_EXT: Record<string, string> = {
  '.md': 'text/markdown',
  '.markdown': 'text/markdown',
  '.mdx': 'text/markdown',
  '.txt': 'text/plain',
  '.csv': 'text/csv',
  '.tsv': 'text/tab-separated-values',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.xls': 'application/vnd.ms-excel',
  '.json': 'application/json',
  '.yaml': 'text/yaml',
  '.yml': 'text/yaml',
  '.toml': 'text/plain',
  '.html': 'text/html',
  '.css': 'text/css',
  '.js': 'text/javascript',
  '.ts': 'text/typescript',
  '.tsx': 'text/typescript',
  '.jsx': 'text/javascript',
  '.py': 'text/x-python',
  '.sh': 'text/x-shellscript',
  '.sql': 'text/x-sql',
  '.xml': 'application/xml',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.avif': 'image/avif',
  '.pdf': 'application/pdf',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
};

const DOC_EXTS = new Set(['.md', '.markdown', '.mdx', '.txt']);
const TABLE_EXTS = new Set(['.csv', '.tsv', '.xlsx', '.xls']);
const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.avif', '.svg']);
const TEXT_PREVIEW_EXTS = new Set([
  '.md',
  '.markdown',
  '.mdx',
  '.txt',
  '.csv',
  '.tsv',
  '.json',
  '.yaml',
  '.yml',
  '.toml',
  '.html',
  '.css',
  '.js',
  '.ts',
  '.tsx',
  '.jsx',
  '.py',
  '.sh',
  '.sql',
  '.xml',
  '.svg',
]);

function sanitizeExtension(ext: string): string {
  const clean = ext.toLowerCase().replace(/[^a-z0-9.]/g, '');
  if (!clean || clean === '.') return '';
  return clean.startsWith('.') ? clean.slice(0, 12) : `.${clean.slice(0, 11)}`;
}

export function inferMimeAndExt(
  filenameOrPath?: string,
  explicitMime?: string,
  kind?: ArtifactKind,
  bytes?: Buffer | null,
): { mimeType: string; ext: string } {
  const rawExt = filenameOrPath ? sanitizeExtension(extname(filenameOrPath)) : '';
  if (rawExt && MIME_BY_EXT[rawExt]) {
    const trimmedMime = explicitMime?.trim();
    return {
      mimeType: trimmedMime && trimmedMime.length > 0 ? trimmedMime : MIME_BY_EXT[rawExt],
      ext: rawExt,
    };
  }
  if (explicitMime?.trim()) {
    const lower = explicitMime.trim().toLowerCase();
    for (const [ext, mime] of Object.entries(MIME_BY_EXT)) {
      if (mime === lower) return { mimeType: lower, ext: rawExt || ext };
    }
    return { mimeType: lower, ext: rawExt };
  }
  if (kind === 'doc') return { mimeType: 'text/markdown', ext: rawExt || '.md' };
  if (kind === 'table') return { mimeType: 'text/csv', ext: rawExt || '.csv' };
  if (kind === 'image') return { mimeType: 'image/png', ext: rawExt || '.png' };
  if (kind === 'design') return { mimeType: 'application/vnd.droidex.design+json', ext: '.json' };
  if (kind === 'change') return { mimeType: 'application/vnd.droidex.change+json', ext: '.json' };
  // The name says nothing, so the bytes do.
  const isText = bytes && isUtf8(bytes) && !bytes.includes(0);
  return { mimeType: isText ? 'text/plain' : 'application/octet-stream', ext: rawExt };
}

export function inferArtifactKind(filenameOrPath?: string, mimeType?: string): ArtifactKind {
  const ext = filenameOrPath ? sanitizeExtension(extname(filenameOrPath)) : '';
  if (DOC_EXTS.has(ext)) return 'doc';
  if (TABLE_EXTS.has(ext)) return 'table';
  if (IMAGE_EXTS.has(ext)) return 'image';
  const mime = (mimeType ?? '').toLowerCase();
  if (mime.startsWith('image/')) return 'image';
  if (mime === 'text/csv' || mime === 'text/tab-separated-values' || mime.includes('spreadsheet'))
    return 'table';
  if (mime === 'text/markdown' || mime === 'text/plain') return 'doc';
  return 'file';
}

export function isTextReadableArtifact(mimeType: string, ext: string): boolean {
  if (TEXT_PREVIEW_EXTS.has(ext.toLowerCase())) return true;
  const lower = mimeType.toLowerCase();
  return (
    lower.startsWith('text/') ||
    lower === 'application/json' ||
    lower === 'application/xml' ||
    lower === 'image/svg+xml'
  );
}

/** Builds a clean plain/structured preview excerpt for fast cards and FTS indexing. */
export function buildPreviewText(bytes: Buffer, mimeType: string, ext: string): string {
  if (!isTextReadableArtifact(mimeType, ext)) return '';
  const raw = bytes.subarray(0, 16 * 1024).toString('utf8');
  return raw.replace(/\r\n/g, '\n').trim().slice(0, 1200);
}

export class LibraryObjectStore {
  readonly rootDir: string;

  constructor(objectsDir: string) {
    this.rootDir = resolve(objectsDir);
    mkdirSync(this.rootDir, { recursive: true, mode: 0o700 });
  }

  /** Stores content-addressed bytes atomically (0o600) and returns its sha256 hash. */
  put(
    bytes: Buffer,
    ext: string,
    knownHash?: string,
  ): { contentHash: string; path: string; sizeBytes: number } {
    const safeExt = sanitizeExtension(ext);
    const contentHash = knownHash ?? createHash('sha256').update(bytes).digest('hex');
    const filename = `${contentHash}${safeExt}`;
    const targetPath = join(this.rootDir, filename);
    if (!existsSync(targetPath)) {
      const tmpPath = join(this.rootDir, `.tmp-${randomUUID()}`);
      try {
        writeFileSync(tmpPath, bytes, { mode: 0o600 });
        renameSync(tmpPath, targetPath);
      } catch (error) {
        try {
          unlinkSync(tmpPath);
        } catch {
          // Ignore cleanup failure.
        }
        throw error;
      }
    }
    return { contentHash, path: targetPath, sizeBytes: bytes.byteLength };
  }

  resolvePath(contentHash: string, ext: string): string | null {
    if (!/^[a-f0-9]{64}$/.test(contentHash)) return null;
    const safeExt = sanitizeExtension(ext);
    const candidate = resolve(this.rootDir, `${contentHash}${safeExt}`);
    if (!candidate.startsWith(`${this.rootDir}/`) && !candidate.startsWith(`${this.rootDir}\\`)) {
      return null;
    }
    return existsSync(candidate) ? candidate : null;
  }

  readBytes(contentHash: string, ext: string): Buffer | null {
    const path = this.resolvePath(contentHash, ext);
    if (!path) return null;
    return readFileSync(path);
  }
}
