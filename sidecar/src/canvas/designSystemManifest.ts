// design-system.json sits at the root of a source tree built on a kit version
// (a canvas export or a new app). It names that version by id and version, the
// kit's name for people reading it, and the mode the tree starts in.

import { realpath } from 'node:fs/promises';
import type { DesignSystemRef } from '@droidex/protocol';
import { AUTO_DESIGN_SYSTEM_ID } from './autoDesignSystemRef.js';
import { isFileSystemError, readProjectText } from './projectPaths.js';
import { designSystemRefSchema } from './schema.js';

export const DESIGN_SYSTEM_MANIFEST = 'design-system.json';

/**
 * The kit version the folder's manifest names, or undefined when it has no
 * valid one or names Auto, which sets no standard to build to.
 */
export async function readDesignSystemManifest(
  folder: string,
): Promise<DesignSystemRef | undefined> {
  let root: string;
  try {
    root = await realpath(folder);
  } catch (error) {
    if (!isFileSystemError(error)) throw error;
    return undefined;
  }
  const read = await readProjectText(root, DESIGN_SYSTEM_MANIFEST);
  if ('problem' in read) return undefined;
  let json: unknown;
  try {
    json = JSON.parse(read.text);
  } catch {
    return undefined;
  }
  const parsed = designSystemRefSchema.strip().safeParse(json);
  return parsed.success && parsed.data.id !== AUTO_DESIGN_SYSTEM_ID ? parsed.data : undefined;
}
