// The droidex-canvas MCP server: one chat's design tools, in CANVAS_TOOL_NAMES
// order. Each tool runs under the chat's current turn lease (canvasMcpContext),
// answers { ok: true, ... } or the failure envelope with its next step
// (canvasMcpValidation), and is listed with a strict schema (canvasMcpSchemas).

import { ACP_PROVIDER_KINDS, type ProviderKind, type SessionPurpose } from '@droidex/protocol';
import type { CanvasCapture } from './canvasCaptures.js';
import { canvasMcpAppTools } from './canvasMcpAppTools.js';
import { canvasMcpBoardTools } from './canvasMcpBoardTools.js';
import { canvasToolContext } from './canvasMcpContext.js';
import { canvasMcpDesignSystemTools } from './canvasMcpDesignSystemTools.js';
import { canvasMcpFrameTools } from './canvasMcpFrameTools.js';
import { canvasMcpImageTools } from './canvasMcpImageTools.js';
import { CANVAS_MCP_SERVER_NAME } from './canvasMcpNames.js';
import { CanvasMcpServer } from './canvasMcpTransport.js';
import { validateCanvasTool } from './canvasMcpValidation.js';
import type { CanvasTurns } from './canvasTurnContext.js';
import type { CanvasWorkspace } from './CanvasWorkspace.js';
import type { ImportProjectImage } from './desktopImageChannel.js';
import {
  DESIGN_CANVAS_MCP_INSTRUCTIONS,
  DESIGN_SESSION_GUIDANCE,
} from './designSessionGuidance.js';
import type { KitPreviews } from './kitPreviews.js';

export function canvasMcpInstructions(
  kind: ProviderKind,
  purpose?: SessionPurpose,
): string | undefined {
  if (purpose !== 'design') return undefined;
  return ACP_PROVIDER_KINDS.some((provider) => provider === kind)
    ? DESIGN_SESSION_GUIDANCE
    : DESIGN_CANVAS_MCP_INSTRUCTIONS;
}

/** One endpoint belongs to one chat; no tool argument can choose another chat. */
export function createCanvasMcpServer(
  workspace: () => Promise<CanvasWorkspace>,
  turns: Pick<CanvasTurns, 'activeScope' | 'requireScope' | 'scopeEnded'>,
  capture: CanvasCapture,
  kits: Pick<KitPreviews, 'check'>,
  getAppSessionId: () => string,
  projectFolder: (appSessionId: string) => string | null,
  importImage: ImportProjectImage,
  instructions?: string,
) {
  const context = canvasToolContext({
    workspace,
    turns,
    capture,
    kits,
    getAppSessionId,
    projectFolder,
    importImage,
  });
  const tools = [
    ...canvasMcpBoardTools(context),
    ...canvasMcpFrameTools(context),
    ...canvasMcpImageTools(context),
    ...canvasMcpDesignSystemTools(context),
    ...canvasMcpAppTools(context),
  ];
  return new CanvasMcpServer(
    { name: CANVAS_MCP_SERVER_NAME, version: '2.0.0', tools: tools.map(validateCanvasTool) },
    instructions,
  );
}
