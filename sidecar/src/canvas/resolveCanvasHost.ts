import { canvasError } from './canvasError.js';
import { CanvasScopes } from './canvasScopes.js';
import { CanvasTurns } from './canvasTurnContext.js';
import type { CanvasWorkspace } from './CanvasWorkspace.js';
import type { CanvasCapture } from './canvasCaptures.js';
import type { KitPreviews } from './kitPreviews.js';
import type { ImportProjectImage } from './desktopImageChannel.js';

export interface CanvasHostOptions {
  canvasTurns?: CanvasTurns;
  canvasWorkspace?: () => Promise<CanvasWorkspace>;
  canvasCapture?: CanvasCapture;
  kitPreviews?: Pick<KitPreviews, 'check'>;
  importProjectImage?: ImportProjectImage;
}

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
