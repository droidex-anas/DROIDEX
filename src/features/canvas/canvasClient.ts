// The one Canvas client the renderer uses. Subscriptions and in-flight requests
// are per client, so the pane, Design mode and the chat bootstrap share this one
// rather than each opening its own view of the same canvases.

import { bridge } from '../../lib/bridge';
import { BoardHistory } from './boardHistory';
import { answerCaptureRequest } from './captureCanvasImage';
import { CanvasClient, canvasMessage } from './client';
import type { HistoryClient } from './frameHistory';
import { FrameRemovals } from './frameRemovals';
import {
  CANVAS_LIMITS,
  type CanvasSummary,
  type DesignSystemAdherence,
  type PreviewReport,
} from '@droidex/protocol';
import { toast } from '../../lib/toast';
import { VariantSets } from './variantSets';

export const canvasClient = new CanvasClient(bridge);
export const boardHistory = new BoardHistory();
export const frameRemovals = new FrameRemovals(canvasClient, boardHistory);
export const variantSets = new VariantSets(canvasClient, boardHistory, frameRemovals);

// Every page answers an agent's screenshot request; the sidecar counts only the
// pages watching that canvas, and a lost answer costs the agent only that capture.
bridge.subscribe((event) => {
  if (event.type !== 'canvas.captureRequest') return;
  void answerCaptureRequest(event).then((report) => bridge.sendIfConnected(report));
});

/**
 * Tells the sidecar what a mounted preview did, so the agent hears about a
 * design that built and then stopped while rendering. Nothing waits on the
 * reply: a report lost to a disconnect costs the agent only its confirmation.
 */
export function reportPreview(canvasId: string, report: PreviewReport): void {
  bridge.sendIfConnected({
    type: 'canvas.reportPreview',
    requestId: crypto.randomUUID(),
    canvasId,
    report,
  });
}

/** A chat's way to a canvas's version history; `useFrameHistory` keys on its identity. */
export function canvasHistoryClient(appSessionId: string, canvasId: string): HistoryClient {
  return {
    listRevisions: (designId) =>
      canvasClient.revisions.list(canvasId, designId, {
        limit: CANVAS_LIMITS.maxRevisionPageSize,
      }),
    switchRevision: (input) => canvasClient.revisions.switchTo(appSessionId, canvasId, input),
  };
}

export function setDesignRule(
  appSessionId: string,
  canvas: CanvasSummary,
  rule: DesignSystemAdherence,
): void {
  if (rule === canvas.designSystemAdherence) return;
  canvasClient
    .setDesignSystemAdherence(appSessionId, canvas.canvasId, rule)
    .catch((error: unknown) => {
      toast.error(canvasMessage(error));
    });
}
