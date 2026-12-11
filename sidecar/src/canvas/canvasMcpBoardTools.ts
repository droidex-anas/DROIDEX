// The canvas tools that look without changing anything: the board, a frame's
// source, and frames as DROIDEX renders them.

import { tool, type DroidTool } from '@factory/droid-sdk/node';
import { agentElement, agentFrame, buildReport } from './canvasAgentReport.js';
import { agentAnnotation } from './canvasAnnotationReport.js';
import { canvasError, CanvasCommandError } from './canvasError.js';
import { withinScope, type CanvasToolContext, type TurnScope } from './canvasMcpContext.js';
import { readSchema, sourceSchema, sourceShape, viewSchema } from './canvasMcpSchemas.js';
import { designSystemBrief } from './designSystemBrief.js';
import type { CanvasSnapshot } from '@droidex/protocol';

/** Why a frame can be missing from a view without failing the rest. */
const UNSEEN: ReadonlySet<string> = new Set(['capture_unavailable', 'invalid_input']);

export function canvasMcpBoardTools(context: CanvasToolContext): DroidTool[] {
  /** The selected kit's brief on a lease's first read, so the agent need not fetch it. */
  const openingBrief = async (scope: TurnScope, whole: CanvasSnapshot | null) => {
    if (context.opened.has(scope)) return {};
    const designSystem = await designSystemBrief(scope.context.designSystem, {
      projectFolder: context.projectFolder(scope.appSessionId),
      hasDesigns: whole?.frames.some((frame) => frame.revisionId !== null) ?? false,
    });
    return { designSystem };
  };

  return [
    tool(
      'canvas_read',
      'Read this chat’s canvas; call it first in every turn. Returns a page of its frames (limit of them from offset, with totalFrames), each with its designId, name, rect, layoutVersion, revisionId and build. Also returns what the user pinned for this turn (frames, which are then the only ones the turn may change; elements; images), every annotation with the frames it is over, near or points at, and the design system to follow. The turn’s first read adds that design system’s brief: token names, primitives, component names and guidance.',
      readSchema.shape,
      (raw) =>
        context.run(raw, 'read', async (scope) => {
          const { offset, limit } = readSchema.parse(raw);
          const whole = await context.wholeBoard(scope);
          const brief = await openingBrief(scope, whole);
          const snapshot = whole && withinScope(whole, scope);
          const board = snapshot
            ? await boardSummary(context, scope, snapshot, offset, limit)
            : { attached: false, frames: [] };
          context.opened.add(scope);
          return { pinned: scope.context, ...brief, ...board };
        }),
    ),
    tool(
      'canvas_source',
      'Read a frame’s source files, or only the lines that write one element the user picked. Use it before changing a frame you did not just write. Returns every file path of the revision with the files asked for, or the element’s file, lines and source.',
      sourceShape,
      (raw) =>
        context.run(raw, 'read', async (scope) => {
          const input = sourceSchema.parse(raw);
          const { canvasId, frame } = await context.scopedFrame(scope, input.designId);
          const revisionId = input.revisionId ?? frame.revisionId;
          if (revisionId === null)
            throw canvasError('invalid_input', 'That frame has no source yet.', {
              next: 'Write its main.tsx with canvas_write, expectedRevisionId null.',
            });
          const { designId } = frame;
          const files = await (
            await context.workspace()
          ).readFiles(canvasId, {
            designId,
            revisionId,
          });
          if (input.elementId) {
            const element = agentElement(frame.build, files, revisionId, input.elementId);
            if (!element)
              throw canvasError(
                'invalid_input',
                'Elements are read only from the frame’s current ready build.',
                {
                  next: 'Read the file that writes it with canvas_source and paths instead.',
                },
              );
            return { designId, revisionId, element };
          }
          const paths = Object.keys(files).sort();
          const selected = input.paths ?? paths;
          if (selected.some((path) => !Object.hasOwn(files, path)))
            throw canvasError('invalid_source_path', 'That file is not in this revision.', {
              next: 'Call canvas_source without paths to list the revision’s files.',
            });
          const read = Object.fromEntries(selected.map((path) => [path, files[path]]));
          return { designId, revisionId, paths, files: read };
        }),
    ),
    tool(
      'canvas_view',
      'See one to four frames as DROIDEX renders them: a PNG of each frame’s current revision, beside its build and layout report (empty space, content wider than the frame, clipped text). Use it to check your frames before you reply, or to compare variants. It needs a ready build and the canvas open in a DROIDEX window, though the frames need not be on screen; a frame it cannot capture is listed with the reason.',
      viewSchema.shape,
      (raw) =>
        context.run(raw, 'read', async (scope) => {
          const { designIds } = viewSchema.parse(raw);
          const { previews } = await context.workspace();
          const frames: Record<string, unknown>[] = [];
          const pngs: string[] = [];
          let unseen: CanvasCommandError | undefined;
          // Each frame is captured on its own, so one that cannot be seen is
          // reported beside the rest rather than failing the view.
          for (const designId of designIds) {
            try {
              const { canvasId, frame } = await context.scopedFrame(scope, designId);
              const png = await context.captureFrame(canvasId, frame, scope, {
                format: 'png',
                scale: null,
              });
              pngs.push(png);
              const { name, rect, revisionId } = frame;
              const build = buildReport(frame, previews.reportFor(canvasId, frame));
              frames.push({ designId, name, rect, revisionId, build, image: pngs.length });
            } catch (error) {
              if (!(error instanceof CanvasCommandError) || !UNSEEN.has(error.code)) throw error;
              unseen ??= error;
              frames.push({ designId, unavailable: error.message });
            }
          }
          // With no frame captured, the view fails as its first frame did.
          if (unseen && pngs.length === 0) throw unseen;
          return { frames, pngs };
        }),
    ),
  ];
}

/** The board as the lease sees it: one page of its frames, and every annotation. */
async function boardSummary(
  context: CanvasToolContext,
  scope: TurnScope,
  snapshot: CanvasSnapshot,
  offset: number,
  limit: number,
) {
  const { canvasId } = snapshot;
  const { previews, settings } = await context.workspace();
  return {
    attached: true,
    canvasId,
    designSystemAdherence: settings.designSystemAdherence(canvasId),
    sequence: snapshot.sequence,
    totalFrames: snapshot.frames.length,
    frames: snapshot.frames
      .slice(offset, offset + limit)
      .map((frame) => agentFrame(frame, previews.reportFor(canvasId, frame))),
    annotationsVersion: snapshot.annotationsVersion,
    annotations: snapshot.annotations.map((annotation) =>
      agentAnnotation(annotation, snapshot.frames, scope.appSessionId),
    ),
  };
}
