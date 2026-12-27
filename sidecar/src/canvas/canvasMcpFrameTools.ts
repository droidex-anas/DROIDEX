// The canvas tools that change frames: making them, writing and editing their
// source, placing and removing them, and the notes drawn beside them.

import { tool, type DroidTool } from '@factory/droid-sdk/node';
import {
  alignRects,
  distributeRects,
  type CanvasErrorCode,
  type EditElementInput,
  type FrameRect,
} from '@droidex/protocol';
import { agentFrame, writeReport } from './canvasAgentReport.js';
import { agentAnnotation } from './canvasAnnotationReport.js';
import { annotateCanvasInputSchema } from './canvasAnnotationSchema.js';
import { editCanvasElement } from './canvasElementEdit.js';
import { canvasError, CanvasCommandError } from './canvasError.js';
import type { CanvasToolContext, TurnScope } from './canvasMcpContext.js';
import {
  annotateSchema,
  annotateShape,
  arrangeSchema,
  arrangeShape,
  createSchema,
  editSchema,
  editShape,
  removeSchema,
  writeSchema,
  writeShape,
} from './canvasMcpSchemas.js';
import type { CanvasWorkspace } from './CanvasWorkspace.js';
import { arrangeFramesInputSchema } from '@droidex/protocol/wire';
import { writeFilesInputSchema } from './schema.js';

const REWRITE_ELEMENT = 'Read its file with canvas_source and change it with canvas_write.';
/** What an edit refusal means to the agent, where the pane's words ask the user to reselect. */
const EDIT_REFUSALS: Partial<Record<CanvasErrorCode, string>> = {
  stale_revision: 'The frame has changed since the user picked this element.',
  stale_reference: 'The frame has changed or not yet built since the user picked this element.',
  ambiguous_element:
    'This element is written by code or shared with other elements, so it cannot be edited directly.',
};

export function canvasMcpFrameTools(context: CanvasToolContext): DroidTool[] {
  return [
    tool(
      'canvas_create',
      'Add one to four named frames to the canvas for the screens, comparisons or interactive visualizations the user asked for, then write each with canvas_write. placeBeside puts variants in a row below an existing frame, with variantOf naming it on each; seed starts a frame from existing work instead of empty source. Reuse an empty or failed frame rather than adding a duplicate. Returns the new frames.',
      createSchema.shape,
      (raw) =>
        context.run(raw, 'mutation', async (scope) => {
          const { mutationId, frames, placeBeside } = createSchema.parse(raw);
          // Read before the create binds this turn's lease to the canvas it makes.
          const attachesChat = scope.canvasId === null;
          const created = await (
            await context.workspace()
          ).create(scope, { mutationId, frames, placeBeside });
          return {
            ...(attachesChat ? { chatAttached: true } : {}),
            created: {
              canvasId: created.canvasId,
              frames: created.frames.map((frame) => agentFrame(frame, null)),
            },
          };
        }),
    ),
    tool(
      'canvas_write',
      'Write a frame’s source: complete files that replace the ones they name. main.tsx default-exports a React component; other relative .tsx, .ts and .css files are modules it imports. Imports may name react, lucide-react, simple-icons, recharts and @droidex/design-system, and Tailwind is available; copy a project component in as a relative module. The root fills the frame at any size (w-full min-h-screen, no fixed pixel width or height), and its content reflows from 360px wide up and to any height: rows wrap or stack, grids step up by breakpoint, the page grows and scrolls (h-screen only for an app shell whose panels scroll). When the user explores, compares or visualizes, make it interactive, with real controls, state and data. Waits for the build and returns it: fix a failure, diagnostic or layout note and write again.',
      writeShape,
      (raw) =>
        context.run(raw, 'mutation', async (scope) => {
          const { mutationId, designId, expectedRevisionId, files, deletedPaths, designSystem } =
            writeSchema.parse(raw);
          const input = writeFilesInputSchema.parse({
            mutationId,
            designId,
            expectedRevisionId,
            files,
            deletedPaths,
            designSystem,
          });
          const owner = await context.workspace();
          return writeReport(owner, scope.canvasId, await owner.write(scope, input));
        }),
    ),
    tool(
      'canvas_edit',
      'Change the text or the styles of one element the user picked for this turn, named by its designId and elementId. Styles become Tailwind classes, using the frame’s design-system tokens where they match. Commits a new revision and returns its build. canvas_edit works only until the frame changes; after any change to it, use canvas_write, as for any other change.',
      editShape,
      (raw) =>
        context.run(raw, 'mutation', async (scope) => {
          const { mutationId, designId, elementId, change } = editSchema.parse(raw);
          const element = pickedElement(scope, designId, elementId);
          const owner = await context.workspace();
          const receipt = await editPicked(owner, scope, { mutationId, edit: { element, change } });
          return writeReport(owner, scope.canvasId, receipt);
        }),
    ),
    tool(
      'canvas_arrange',
      'Move, resize, align or distribute frames on the board. Give each frame its whole new rect, or leave rects out and name align (an edge or centre) or distribute (horizontal or vertical) to place the listed frames from where they stand. Each frame needs the layoutVersion canvas_read listed. Changes the board only, never source.',
      arrangeShape,
      (raw) =>
        context.run(raw, 'mutation', async (scope) => {
          const input = arrangeSchema.parse(raw);
          const place = placement(input);
          // The ask without its scope, which a retry after a steer names anew.
          const { mutationId, frames: asked, align, distribute } = input;
          const intent = { mutationId, frames: asked, align, distribute };
          const owner = await context.workspace();
          // Align and distribute are recorded by the ask, not by the rects worked out
          // from it, and a retry finds its receipt before any frame is placed again.
          const designIds = asked.map(({ designId }) => designId);
          const recorded = place && owner.recordedArrange(scope, designIds, mutationId, intent);
          if (recorded) return { change: recorded };
          const frames = place ? await placed(context, scope, asked, place) : asked;
          const arrange = arrangeFramesInputSchema.parse({ mutationId, frames });
          return {
            change: await owner.frameEdits.arrange(scope, arrange, place ? intent : arrange),
          };
        }),
    ),
    tool(
      'canvas_remove',
      'Remove frames from the canvas. You cannot bring a removed frame back, so remove only frames you made in this chat or the user asked you to remove; when the user pinned frames for this turn, only those can be removed. Returns removedDesignIds.',
      removeSchema.shape,
      (raw) =>
        context.run(raw, 'mutation', async (scope) => {
          const { mutationId, designIds } = removeSchema.parse(raw);
          await (await context.workspace()).frameEdits.removeFrames(scope, mutationId, designIds);
          return { removedDesignIds: designIds };
        }),
    ),
    tool(
      'canvas_annotate',
      'Draw your own notes on the board beside the frames: rect, ellipse, line (arrowStart, arrowEnd), path, text or sticky note, in board coordinates with a colour token. Upsert by id to redraw and list ids in deletes to remove; only annotations you authored can change. Needs the annotationsVersion canvas_read listed. Never changes frames.',
      annotateShape,
      (raw) =>
        context.run(raw, 'mutation', async (scope) => {
          const { mutationId, expectedAnnotationsVersion, upserts, deletes } =
            annotateSchema.parse(raw);
          const input = annotateCanvasInputSchema.parse({
            mutationId,
            expectedAnnotationsVersion,
            upserts,
            deletes,
          });
          const owner = await context.workspace();
          const { annotations } = await owner.annotations.annotate(scope, input);
          const frames = (await context.board(scope))?.frames ?? [];
          return {
            annotationsVersion: annotations.version,
            annotations: annotations.upserted.map((annotation) =>
              agentAnnotation(annotation, frames, scope.appSessionId),
            ),
            removedIds: annotations.removedIds,
          };
        }),
    ),
  ];
}

/** The element as the user picked it, which is the only element an agent edit may name. */
function pickedElement(scope: TurnScope, designId: string, elementId: string) {
  const picked = scope.context.elements.find(
    (element) => element.designId === designId && element.elementId === elementId,
  );
  if (!picked)
    throw canvasError('invalid_input', 'That element is not one the user picked for this turn.', {
      next: REWRITE_ELEMENT,
    });
  return picked;
}

async function editPicked(owner: CanvasWorkspace, scope: TurnScope, input: EditElementInput) {
  try {
    return (await editCanvasElement(owner, scope, input)).receipt;
  } catch (error) {
    const message = error instanceof CanvasCommandError && EDIT_REFUSALS[error.code];
    if (!message) throw error;
    throw canvasError(error.code, message, { next: REWRITE_ELEMENT });
  }
}

/** Where align or distribute puts the frames, or null for frames given their own rects. */
function placement(input: {
  align?: Parameters<typeof alignRects>[1];
  distribute?: Parameters<typeof distributeRects>[1];
}): ((rects: FrameRect[]) => FrameRect[]) | null {
  const { align, distribute } = input;
  if (align) return (rects) => alignRects(rects, align);
  if (distribute) return (rects) => distributeRects(rects, distribute);
  return null;
}

/**
 * The frames at the places `place` gives them from where they stand now. A
 * retry computes the same places, since aligned or distributed frames stay put.
 */
async function placed(
  context: CanvasToolContext,
  scope: TurnScope,
  frames: { designId: string; expectedLayoutVersion: number }[],
  place: (rects: FrameRect[]) => FrameRect[],
) {
  const board = await context.board(scope);
  const rects = place(
    frames.map(({ designId }) => context.frameIn(scope, board, designId).frame.rect),
  );
  return frames.map(({ designId, expectedLayoutVersion }, index) => ({
    designId,
    expectedLayoutVersion,
    rect: rects[index],
  }));
}
