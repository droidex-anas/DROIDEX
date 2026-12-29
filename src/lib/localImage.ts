// Turns a local image reference (absolute path, ~-path, or file:// URL) into a
// URL the renderer can actually load. Absolute paths cannot be used directly:
// the renderer origin is http://localhost in dev and file:// when packaged, so
// they resolve against the wrong root. The desktop app serves them through the
// droidex-img scheme instead (electron/localImages.cjs).

import { isRemoteClient } from './desktop';
import { comparablePath, normalizePath } from './pathComparison';

const LOCAL_IMAGE_SCHEME = 'droidex-img';
const REMOTE_LOCAL_IMAGE_PATH = '/__droidex_remote/local-image';

// Must mirror MIME_BY_EXTENSION in electron/localImages.cjs: a URL for any other
// type would only ever come back 404.
const LOCAL_IMAGE_EXTENSIONS = ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'avif', 'svg'];

/** The file path carried by a droidex-img URL, or null for anything else. */
function localSchemePath(reference: string): string | null {
  if (!/^droidex-img:/i.test(reference.trim())) return null;
  try {
    return new URL(reference.trim()).searchParams.get('p');
  } catch {
    return null;
  }
}

/** Last segment of a path or URL, used as the display label for an image. */
export function pathBaseName(reference: string): string {
  // A droidex-img URL keeps its path in ?p=, so the segment before the query is
  // just "local" — read the real path back out instead of labelling it that.
  const localPath = localSchemePath(reference);
  const path = localPath ?? reference;
  // Query and fragment delimiters belong to remote references. Once `p` has
  // been decoded it is a filesystem path, where either character may be part of
  // the actual file name.
  const withoutQuery = localPath === null ? path.split(/[?#]/)[0] : path;
  const slash = Math.max(withoutQuery.lastIndexOf('/'), withoutQuery.lastIndexOf('\\'));
  return slash >= 0 ? withoutQuery.slice(slash + 1) : withoutQuery;
}

/** True when the path or URL ends in an image extension the app can display. */
export function isImagePath(reference: string): boolean {
  return isImageFilePath(reference.split(/[?#]/)[0]);
}

/** isImagePath for a filesystem path, where ? and # are part of the file name. */
export function isImageFilePath(path: string): boolean {
  const ext = path.slice(path.lastIndexOf('.') + 1).toLowerCase();
  return path.includes('.') && LOCAL_IMAGE_EXTENSIONS.includes(ext);
}

// Mirrors VIDEO_MIMES in electron/localImages.cjs.
const VIDEO_FILE = /\.(?:mp4|m4v|mov|webm|ogv)$/i;

/** True when the path or URL ends in a video extension the app can play. */
export function isVideoPath(reference: string): boolean {
  return VIDEO_FILE.test(localSchemePath(reference) ?? reference.split(/[?#]/)[0]);
}

/**
 * An image reference for a filesystem path. A bare reference ending in ?… or
 * #… reads as a cache-buster or fragment, so an absolute or home path with
 * either in its name goes as the droidex-img URL that carries it whole.
 */
export function fileImageReference(path: string): string {
  const local = rootIsAbsolute(normalizePath(path)) || path.startsWith('~/');
  return local && /[?#]/.test(path) ? localImageUrl(path) : path;
}

/**
 * Splits attachment paths into displayable images and everything else, keeping
 * each group in its original order. Prompts carry both kinds in one list, so
 * every surface that shows attachments (composer chips, queued rows) needs the
 * same split to render images as thumbnails and the rest as file chips.
 */
export function partitionImagePaths(paths: readonly string[]): {
  images: string[];
  files: string[];
} {
  const images: string[] = [];
  const files: string[] = [];
  for (const path of paths) (isImagePath(path) ? images : files).push(path);
  return { images, files };
}

/** Absolute filesystem path behind a reference, or null when it is not local. */
export function localImageFilePath(reference: string): string | null {
  // Schemes are case-insensitive in URLs, so FILE:// is the same reference.
  if (/^file:\/\//i.test(reference)) {
    try {
      const url = new URL(reference);
      const decoded = decodeURIComponent(url.pathname);
      if (url.host && url.host.toLowerCase() !== 'localhost') return `//${url.host}${decoded}`;
      if (/^\/[a-z]:\//i.test(decoded)) return decoded.slice(1);
      return decoded || null;
    } catch {
      return null;
    }
  }
  if (
    reference.startsWith('/') ||
    reference.startsWith('~/') ||
    /^[a-z]:[\\/]/i.test(reference) ||
    reference.startsWith('\\\\')
  ) {
    // Agent markdown sometimes cache-busts an image ("/tmp/a.png?v=2"); the
    // suffix is not part of the file name and would turn the read into ENOENT.
    return reference.split(/[?#]/)[0];
  }
  return null;
}

/** A URI-encoded path as the disk has it; one that is not encoded right stays as it is. */
export function decodeUriPath(path: string): string {
  try {
    return decodeURIComponent(path);
  } catch {
    return path;
  }
}

function rootIsAbsolute(path: string): boolean {
  return path.startsWith('/') || /^[a-z]:\//i.test(path);
}

// Markdown file destinations are URI-encoded and usually repo-relative. The
// workspace root is the only root they can mean, and traversal outside it is
// refused rather than silently read as another local file.
export function workspaceFilePath(
  reference: string,
  workspaceRoot: string | undefined,
): string | null {
  if (!workspaceRoot?.trim() || reference.includes('://')) return null;
  const relative = decodeUriPath(reference.split(/[?#]/)[0]).replaceAll('\\', '/');
  if (
    !relative ||
    relative.startsWith('/') ||
    relative.startsWith('~/') ||
    /^[a-z]:\//i.test(relative) ||
    /^[a-z][a-z0-9+.-]*:/i.test(relative)
  )
    return null;
  const root = normalizePath(workspaceRoot);
  if (!rootIsAbsolute(root)) return null;
  const rootWithoutTrailing =
    root === '/' || /^[a-z]:\/$/i.test(root) ? root : root.replace(/\/+$/, '');
  const target = normalizePath(`${rootWithoutTrailing}/${relative}`);
  const comparedRoot = comparablePath(rootWithoutTrailing);
  const comparedTarget = comparablePath(target);
  const prefix = comparedRoot.endsWith('/') ? comparedRoot : `${comparedRoot}/`;
  if (comparedTarget === comparedRoot || !comparedTarget.startsWith(prefix)) return null;
  return target;
}

/**
 * Loadable src for an image reference, or null when it cannot be displayed.
 * Remote and inline sources pass through untouched; local paths are rewritten to
 * the droidex-img scheme. Relative paths need the workspace root they belong to;
 * without one there is no honest root to resolve them against.
 */
export function imageSrc(reference: string, workspaceRoot?: string | null): string | null {
  return imageSrcWithWidth(reference, workspaceRoot);
}

/** The raw droidex-img URL for an absolute local path, before Remote's service-worker rewrite. */
export function localImageUrl(filePath: string): string {
  return `${LOCAL_IMAGE_SCHEME}://local/?p=${encodeURIComponent(filePath)}`;
}

/** Display source for a bounded derivative of a local image. Remote URLs need no tunnel change. */
export function imageThumbSrc(
  reference: string,
  width: 128 | 512 | 768,
  workspaceRoot?: string | null,
): string | null {
  return /\.gif(?:[?#&]|$)/i.test(reference)
    ? null
    : imageSrcWithWidth(reference, workspaceRoot, width);
}

/** An attachment's absolute path: as given, or resolved inside the workspace. */
export function attachmentFilePath(
  reference: string,
  workspaceRoot?: string | null,
): string | null {
  // An attachment path is a literal file name, not a URL: no decoding, and any
  // # or ? stays part of it.
  if (rootIsAbsolute(normalizePath(reference))) return reference;
  if (!workspaceRoot || !rootIsAbsolute(normalizePath(workspaceRoot))) return null;
  return normalizePath(`${workspaceRoot}/${reference}`);
}

// Mirrors PREVIEWED_FILE in electron/appProtocols.cjs.
const PREVIEWED_FILE = /\.(?:pdf|docx?|rtf|pptx?|mp4|mov|m4v)$/i;

/** A document's first page or a video's poster, drawn by the desktop's OS previewer. */
export function fileThumbSrc(reference: string, workspaceRoot?: string | null): string | null {
  const filePath = attachmentFilePath(reference, workspaceRoot);
  if (filePath === null || !PREVIEWED_FILE.test(filePath)) return null;
  return loadableLocalImage(`${localImageUrl(filePath)}&w=512`);
}

function imageSrcWithWidth(
  reference: string,
  workspaceRoot?: string | null,
  width?: 128 | 512 | 768,
): string | null {
  const trimmed = reference.trim();
  if (!trimmed) return null;
  if (/^(https?:|data:|blob:)/i.test(trimmed)) return trimmed;
  if (/^droidex-img:/i.test(trimmed)) {
    return loadableLocalImage(width === undefined ? trimmed : `${trimmed}&w=${String(width)}`);
  }
  const filePath =
    localImageFilePath(trimmed) ?? workspaceFilePath(trimmed, workspaceRoot ?? undefined);
  if (filePath === null || !isImageFilePath(filePath)) return null;
  const url = localImageUrl(filePath);
  return loadableLocalImage(width === undefined ? url : `${url}&w=${String(width)}`);
}

/** Loadable src for a video reference, or null when it cannot be played here. */
export function videoSrc(reference: string, workspaceRoot?: string): string | null {
  if (/^https?:/i.test(reference)) return reference;
  // The Remote tunnel carries pictures only.
  if (isRemoteClient()) return null;
  if (localSchemePath(reference) !== null) return reference;
  const filePath = localImageFilePath(reference) ?? workspaceFilePath(reference, workspaceRoot);
  return filePath === null ? null : localImageUrl(filePath);
}

// Droid's GenerateImage reports the full-resolution file (PNG, animated GIF,
// or SVG) on a trailing "Saved to: <path>" line alongside an inline preview
// block; Codex's image_generation reports only the bare path. Prefer the saved
// original and keep inline tool images as fallbacks if that file moved.
export function generatedImagePaths(result?: {
  text?: string;
  images?: readonly string[];
  isError?: boolean;
}): string[] {
  if (!result || result.isError) return [];
  const candidates: string[] = [];
  const add = (candidate: string | undefined) => {
    const trimmed = candidate?.trim();
    if (!trimmed) return;
    const localPath = localImageFilePath(trimmed);
    let resolved: string | null = null;
    if (localPath && isImagePath(localPath)) resolved = localPath;
    else if (/^(?:https?:|data:|blob:|droidex-img:)/i.test(trimmed)) resolved = trimmed;
    if (resolved && !candidates.includes(resolved)) candidates.push(resolved);
  };
  const text = result.text?.trim() ?? '';
  if (text) {
    if (!text.includes('\n')) add(text);
    let savedPath: string | undefined;
    for (const match of text.matchAll(/^Saved to:\s*(.+)$/gim)) {
      const candidate = match[1].trim();
      if (candidate) savedPath = candidate;
    }
    add(savedPath);
  }
  for (const image of result.images ?? []) add(image);
  return candidates;
}

// A Remote browser has no droidex-img scheme; its service worker answers this
// path with the bytes the laptop sends back (remote-web/public/sw.js).
function loadableLocalImage(url: string): string {
  if (!isRemoteClient()) return url;
  return `${REMOTE_LOCAL_IMAGE_PATH}?src=${encodeURIComponent(url)}`;
}
