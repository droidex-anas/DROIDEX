// What every canvas MCP tool shares: the turn lease a call runs under, the
// board as that lease sees it, and the frames it may read and capture. One
// context belongs to one chat's endpoint; no tool argument can choose another chat.

import { canvasError, EXPIRED_TURN, outsidePinnedFrames } from './canvasError.js';
import { scopeArgumentSchema } from './canvasMcpSchemas.js';
import { canvasToolFailure } from './canvasMcpValidation.js';
import type { ToolHandlerResult } from '../mcpToolUtils.js';
import type { CanvasFrame, CanvasSnapshot, CaptureImage } from '@droidex/protocol';
import type { CanvasCapture } from './canvasCaptures.js';
import type { CanvasScope } from './canvasScopes.js';
import type { CanvasTurns } from './canvasTurnContext.js';
import type { CanvasWorkspace } from './CanvasWorkspace.js';
import type { ImportProjectImage } from './desktopImageChannel.js';
import type { KitPreviews } from './kitPreviews.js';

export type TurnScope = Extract<CanvasScope, { origin: 'turn' }>;

/** The facts a tool answers with, and the base64 PNGs the model sees beside them, in order. */
export type ToolValue = Record<string, unknown> & { pngs?: string[] };

export interface CanvasToolDeps {
  workspace: () => Promise<CanvasWorkspace>;
  turns: Pick<CanvasTurns, 'activeScope' | 'requireScope' | 'scopeEnded'>;
  capture: CanvasCapture;
  kits: Pick<KitPreviews, 'check'>;
  getAppSessionId: () => string;
  projectFolder: (appSessionId: string) => string | null;
  importImage: ImportProjectImage;
}

export type CanvasToolContext = ReturnType<typeof canvasToolContext>;

export function canvasToolContext(deps: CanvasToolDeps) {
  const { workspace, turns, capture } = deps;
  /** The leases canvas_read has answered under; its first read of each carries the kit brief. */
  const opened = new WeakSet<TurnScope>();

  /**
   * Runs one call under the lease it names, or the chat's newest live one, and
   * answers { ok: true, ...facts } or the failure envelope. A read revalidates
   * its lease before it answers; a mutation has crossed its owner's publication gate.
   */
  const run = async (
    input: unknown,
    completion: 'read' | 'mutation',
    handler: (scope: TurnScope) => Promise<ToolValue> | ToolValue,
  ): Promise<ToolHandlerResult> => {
    try {
      const appSessionId = deps.getAppSessionId();
      const { scopeId } = scopeArgumentSchema.parse(input);
      const scope = scopeId
        ? turns.requireScope(scopeId, appSessionId)
        : turns.activeScope(appSessionId);
      if (scope?.origin !== 'turn') throw canvasError('scope_expired', EXPIRED_TURN);
      // A call that names no lease binds to the newest one when it arrives, not
      // when the model made it, so a late call could land in a later turn or
      // under a steer's lease: it may change the canvas only under a lease
      // canvas_read has answered.
      if (completion === 'mutation' && !scopeId && !opened.has(scope))
        throw canvasError(
          'scope_expired',
          'The canvas has not been read since the user’s latest message.',
          { next: 'Call canvas_read, then call again.' },
        );
      const { pngs = [], ...facts } = await handler(scope);
      if (completion === 'read') turns.requireScope(scope.scopeId);
      const text = JSON.stringify({ ok: true, ...facts });
      if (pngs.length === 0) return text;
      return {
        content: [
          { type: 'text', text },
          ...pngs.map((data) => ({ type: 'image' as const, data, mimeType: 'image/png' })),
        ],
      };
    } catch (error) {
      return { isError: true, content: [{ type: 'text', text: canvasToolFailure(error) }] };
    }
  };

  /** Every frame on the lease's canvas, whichever frames the lease may change. */
  const wholeBoard = async (scope: CanvasScope): Promise<CanvasSnapshot | null> =>
    scope.canvasId === null ? null : (await workspace()).snapshot(scope.canvasId);

  /** The board as this lease sees it. */
  const board = async (scope: CanvasScope): Promise<CanvasSnapshot | null> => {
    const snapshot = await wholeBoard(scope);
    return snapshot && withinScope(snapshot, scope);
  };

  /** A frame this lease may use, in a snapshot of the board as the lease sees it. */
  const frameIn = (scope: CanvasScope, snapshot: CanvasSnapshot | null, designId: string) => {
    if (scope.allowedDesignIds !== 'canvas' && !scope.allowedDesignIds.includes(designId))
      throw outsidePinnedFrames();
    const frame = snapshot?.frames.find((entry) => entry.designId === designId);
    if (!snapshot || !frame)
      throw canvasError('invalid_input', 'That frame is not on this canvas.', {
        next: 'Read the board with canvas_read and use a designId it lists.',
      });
    return { canvasId: snapshot.canvasId, frame };
  };

  /** A frame this lease may use, on the canvas the chat is attached to. */
  const scopedFrame = async (scope: CanvasScope, designId: string) =>
    frameIn(scope, await board(scope), designId);

  /** The live preview's image of the frame's current revision, never another one. */
  const captureFrame = async (
    canvasId: string,
    frame: CanvasFrame,
    scope: CanvasScope,
    image: CaptureImage,
  ): Promise<string> => {
    const { designId, revisionId, build } = frame;
    if (revisionId === null)
      throw canvasError('capture_unavailable', 'That frame has no source yet.', {
        next: 'Write its main.tsx with canvas_write first.',
      });
    if (build.status !== 'ready' || build.revisionId !== revisionId)
      throw canvasError('capture_unavailable', 'That revision has no working build to capture.', {
        next: 'Fix its build from the report canvas_read gives, then call again.',
      });
    return capture(canvasId, { designId, revisionId }, turns.scopeEnded(scope.scopeId), image);
  };

  return { ...deps, opened, run, wholeBoard, board, frameIn, scopedFrame, captureFrame };
}

/** The canvas as this lease sees it: every frame, or only the frames it was assigned. */
export function withinScope(snapshot: CanvasSnapshot, scope: CanvasScope): CanvasSnapshot {
  const allowed = scope.allowedDesignIds;
  if (allowed === 'canvas') return snapshot;
  return {
    ...snapshot,
    frames: snapshot.frames.filter((frame) => allowed.includes(frame.designId)),
  };
}
