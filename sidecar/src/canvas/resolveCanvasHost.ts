import type { CanvasWorkspace } from './CanvasWorkspace.js';
import type { CanvasCapture } from './canvasCaptures.js';
import { canvasError } from './canvasError.js';
import { CanvasScopes } from './canvasScopes.js';
import { CanvasTurns } from './canvasTurnContext.js';
import type { ImportProjectImage } from './desktopImageChannel.js';
import type { KitPreviews } from './kitPreviews.js';

export interface CanvasHostOptions {
  // The Canvas lease owner turns mint into. The sidecar entry passes the one the
  // Canvas workspace checks; a harness that opens no workspace gets its own, so
  // turns still mint and revoke exactly as they do in production.
  canvasTurns?: CanvasTurns;
  canvasWorkspace?: () => Promise<CanvasWorkspace>;
  // Asks the renderer pages showing a canvas for an inspect screenshot.
  canvasCapture?: CanvasCapture;
  // Compiles a kit an agent saves before it is written.
  kitPreviews?: Pick<KitPreviews, 'check'>;
  // Asks the desktop app's main process to import an image from a chat's project.
  importProjectImage?: ImportProjectImage;
}

/** What Canvas needs from the app around it; a harness without one gets refusals that say so. */
export function resolveCanvasHost(options: CanvasHostOptions) {
  return {
    canvasTurns: options.canvasTurns ?? new CanvasTurns(new CanvasScopes(), () => null),
    canvasWorkspace:
      options.canvasWorkspace ??
      (() => Promise.reject(new Error('Canvas storage is unavailable.'))),
    canvasCapture:
      options.canvasCapture ??
      (() =>
        Promise.reject(
          canvasError('capture_unavailable', 'No DROIDEX window can capture this design.'),
        )),
    kitPreviews: options.kitPreviews ?? {
      check: () => Promise.reject(new Error('Design system builds are unavailable.')),
    },
    importProjectImage:
      options.importProjectImage ??
      (() =>
        Promise.reject(
          canvasError('storage_failed', 'Importing project images needs the DROIDEX desktop app.'),
        )),
  };
}
