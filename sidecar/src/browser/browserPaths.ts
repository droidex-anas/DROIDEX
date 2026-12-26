import { join, resolve, sep } from 'node:path';
import { droidexUserDataDir } from '../droidexPaths.js';

export function browserDesignReferenceDir(
  appSessionId: string,
  baseDir = droidexUserDataDir(),
): string {
  return join(baseDir, 'design-references', sanitizeSegment(appSessionId));
}

export function isBrowserAssetPath(filePath: string, baseDir = droidexUserDataDir()): boolean {
  const root = resolve(baseDir);
  const target = resolve(filePath);
  return target === root || target.startsWith(`${root}${sep}`);
}

function sanitizeSegment(value: string): string {
  const segment = value.trim().replace(/[^a-zA-Z0-9._-]/g, '-');
  return segment || 'default';
}
