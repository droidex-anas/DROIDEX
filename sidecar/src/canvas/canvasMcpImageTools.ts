// The canvas tools that cross into the chat's project folder: a frame rendered
// to an image file there, and an image there brought onto the canvas.

import { tool, type DroidTool } from '@factory/droid-sdk/node';
import type { CaptureImage } from '@droidex/protocol';
import { canvasError } from './canvasError.js';
import { importFromProject, renderTarget, saveRender } from './canvasImageTool.js';
import type { CanvasToolContext } from './canvasMcpContext.js';
import { exportSchema, importImageSchema } from './canvasMcpSchemas.js';

export function canvasMcpImageTools(context: CanvasToolContext): DroidTool[] {
  return [
    tool(
      'canvas_export',
      'Render a frame’s current revision to an image file in the chat’s project folder, for a deliverable such as a poster, logo, icon or social image: a PNG at 1, 2 or 3 times its CSS size, or an SVG when the frame’s root is a single <svg>. It needs a ready build and the canvas open in a DROIDEX window, and never replaces a file unless overwrite is true. Returns the file’s path, size and bytes, and shows a PNG export.',
      exportSchema.shape,
      (raw) =>
        context.run(raw, 'mutation', async (scope) => {
          const input = exportSchema.parse(raw);
          const target = await renderTarget(
            context.projectFolder(scope.appSessionId),
            input.to,
            input.format,
          );
          const { canvasId, frame } = await context.scopedFrame(scope, input.designId);
          const image: CaptureImage =
            input.format === 'svg' ? { format: 'svg' } : { format: 'png', scale: input.scale };
          const captured = await context.captureFrame(canvasId, frame, scope, image);
          const saved = await saveRender(
            target,
            input.format === 'svg'
              ? { format: 'svg', markup: captured }
              : { format: 'png', base64: captured },
            input.overwrite,
            context.turns.scopeEnded(scope.scopeId),
          );
          return { designId: frame.designId, revisionId: frame.revisionId, ...saved };
        }),
    ),
    tool(
      'canvas_import_image',
      'Import a PNG, JPEG, WebP or SVG image under 10 MiB from the chat’s project folder onto the canvas. Returns its canvas-asset:<assetId> reference, which shows nothing until a frame uses it: place it with canvas_write as <img src="canvas-asset:<assetId>">, or start a vector frame from an SVG with canvas_create’s svg seed.',
      importImageSchema.shape,
      (raw) =>
        context.run(raw, 'mutation', async (scope) => {
          const { from } = importImageSchema.parse(raw);
          if (scope.canvasId === null)
            throw canvasError('invalid_input', 'This chat has no canvas yet.', {
              next: 'Create a frame with canvas_create first, then import the image.',
            });
          return importFromProject(
            context.projectFolder(scope.appSessionId),
            from,
            scope.canvasId,
            context.importImage,
            context.turns.scopeEnded(scope.scopeId),
          );
        }),
    ),
  ];
}
