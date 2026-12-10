// The DROIDEX preset is the app's own kit, exported from a saved version by
// tools/export-kit.mjs: its document and source in droidex/system.json, and the
// cover and preview captures that version had, which ship beside it so the
// picker and the document show them before anything renders live.

import { readFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { storageFailure } from '../canvasError.js';
import { isMissing } from '../designSystemStorage.js';
import { KIT_CATALOG_FILE } from '../kitCatalog.js';
import type { DesignSystemRef } from '@droidex/protocol';
import { DROIDEX_CATALOG } from './catalogs.js';
import kit from './droidex/system.json' with { type: 'json' };

/**
 * The preset as exported, with its catalog, which is written here so a fresh
 * export keeps it; the built-in list validates it with the other kits.
 */
export const DROIDEX_KIT: unknown = {
  ...kit,
  files: { ...kit.files, [KIT_CATALOG_FILE]: DROIDEX_CATALOG },
};

// Built bundles live either at dist/ (entries, workers) or dist/chunks/ (shared
// code-split chunks); the build copies this folder to dist/presets/droidex/.
const CAPTURES_DIR = (() => {
  if (import.meta.url.endsWith('.ts')) {
    return fileURLToPath(new URL('./droidex/', import.meta.url));
  }
  const moduleDir = dirname(fileURLToPath(import.meta.url));
  const distDir = basename(moduleDir) === 'chunks' ? dirname(moduleDir) : moduleDir;
  return join(distDir, 'presets', 'droidex');
})();

/** The capture the preset ships for `item` in that mode, or null when it ships none. */
export async function bundledKitCapture(
  ref: DesignSystemRef,
  item: string,
): Promise<Buffer | null> {
  if (ref.id !== kit.id || ref.version !== kit.version) return null;
  const file =
    item === 'cover' ? `cover-${ref.mode}.png` : join('previews', `${item}-${ref.mode}.png`);
  try {
    return await readFile(join(CAPTURES_DIR, file));
  } catch (error) {
    if (isMissing(error)) return null;
    throw storageFailure('The preview capture could not be read.', error);
  }
}
