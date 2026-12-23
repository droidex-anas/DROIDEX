import { realpathSync, readlinkSync } from 'node:fs';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { isPathInside } from './usage/isPathInside.js';

// Admission cannot yield. Resolve the existing prefix too, so a missing child
// (or a dangling alias after deletion) still belongs to the same checkout.
// Permission and symlink-loop failures degrade to the lexical path rather than
// breaking unrelated session opens; overlapping unknowns stay conservative.
export function canonicalPath(path: string): string {
  return canonical(resolve(path), new Set());
}

function canonical(absolute: string, seen: Set<string>): string {
  try {
    return realpathSync.native(absolute);
  } catch {
    // Missing children are resolved through their existing parent below.
  }
  if (seen.has(absolute)) return absolute;
  seen.add(absolute);
  try {
    return canonical(resolve(dirname(absolute), readlinkSync(absolute)), seen);
  } catch {
    // Not a symlink, or the link itself cannot be read.
  }
  const parent = dirname(absolute);
  return parent === absolute ? absolute : join(canonical(parent, seen), basename(absolute));
}

export function pathWithin(root: string, path: string): boolean {
  return path === root || isPathInside(root, path);
}

/** Where `path` is once the folder `from` has become `to`. */
export function movedPath(path: string, from: string, to: string): string {
  return pathWithin(from, path) ? join(to, relative(from, path)) : path;
}
