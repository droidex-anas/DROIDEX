// Where native build products live: a derived cache beside the canvases,
// rebuildable from canonical source at any time. Keyed by design and revision
// rather than canvas, because a design id is already globally unique.

import { join } from 'node:path';
import { droidexUserDataDir } from '../../droidexPaths.js';

export function nativeBuildDir(): string {
  return join(droidexUserDataDir(), 'canvas-native');
}

/** Where one revision's dylib lands once its compile succeeds. */
export function nativeDylibPath(designId: string, revisionId: string): string {
  return join(nativeBuildDir(), designId, revisionId, 'CanvasDesign.dylib');
}
