import type {
  CreateElicitationRequest,
  CreateElicitationResponse,
  RequestPermissionRequest,
  RequestPermissionResponse,
} from '@agentclientprotocol/sdk/unstable';
import type { Autonomy, SessionInteractionMode } from '@droidex/protocol';
import { permissionTarget } from '../../automations/permissionPolicy.js';
import { sessionsToolDisplay } from '../../sessionsMcpPolicy.js';
import { objectValue } from '../../values.js';
import { mcpElicitation } from '../mcpElicitation.js';
import type { ProviderInteractions } from '../interactions.js';
import { acpToolName } from '../acp/acpEvents.js';
import {
  ACP_CANCELLED_PERMISSION,
  acpAutonomyAllows,
  acpPermissionKind,
  acpPermissionSignature,
  rejectAcpPermission,
  resolveAcpPermissionApproval,
} from '../acp/acpPermissions.js';

function directMcpTool(
  toolCall: RequestPermissionRequest['toolCall'],
  ownedServerAliases: ReadonlyMap<string, string> | undefined,
): { serverName: string; toolName: string } | undefined {
  if (!ownedServerAliases || toolCall.kind !== 'other' || typeof toolCall.name !== 'string')
    return undefined;
  for (const [alias, serverName] of ownedServerAliases) {
    const prefix = `${alias}_`;
    if (toolCall.name.startsWith(prefix) && toolCall.name.length > prefix.length)
      return { serverName, toolName: toolCall.name.slice(prefix.length) };
  }
  return undefined;
}

export async function openCodePermission(
  appSessionId: string,
  request: RequestPermissionRequest,
  interactions: ProviderInteractions,
  signal: AbortSignal,
  control: {
    autonomy: Autonomy;
    interactionMode: SessionInteractionMode;
    ownedServerAliases?: ReadonlyMap<string, string>;
  },
): Promise<RequestPermissionResponse> {
  if (signal.aborted || !interactions.isActive()) return ACP_CANCELLED_PERMISSION;
  const kind = acpPermissionKind(request.toolCall.kind);
  if (
    isTaskPermission(request.toolCall) ||
    (control.interactionMode === 'spec' && (kind === 'edit' || kind === 'exec'))
  )
    return rejectAcpPermission(request.options);
  const toolName = acpToolName(request.toolCall);
  const mcpTool = directMcpTool(request.toolCall, control.ownedServerAliases);
  const input = request.toolCall.rawInput;
  const args = objectValue(input);
  const files = args?.files;
  const patchDeletes =
    kind === 'edit' &&
    Array.isArray(files) &&
    files.some((entry: unknown) => {
      const file = objectValue(entry);
      return file?.type === 'delete' || file?.action === 'delete';
    });
  const allows = (autonomy: Autonomy) =>
    acpAutonomyAllows(kind, autonomy) &&
    (!patchDeletes || autonomy === 'high' || autonomy === 'bypass');
  const display =
    mcpTool && args
      ? sessionsToolDisplay(
          mcpTool.serverName,
          mcpTool.toolName,
          args,
          interactions.sessionFolder?.(),
        )
      : undefined;
  return resolveAcpPermissionApproval({
    appSessionId,
    toolCall: request.toolCall,
    options: request.options,
    kind,
    confirmationType: kind,
    title: display?.title ?? request.toolCall.title ?? toolName,
    detail: display?.detail ?? JSON.stringify(input ?? request.toolCall.title ?? ''),
    signature: acpPermissionSignature('opencode', toolName, request.toolCall),
    ...(mcpTool ? { mcpTools: [permissionTarget(mcpTool, input)] } : {}),
    // Owned DROIDEX MCP tools stay on the shared policy path so automation_delete,
    // unattended-run limits, cross-session guards, and Spec gates still apply.
    autoApprove:
      !mcpTool &&
      allows(control.autonomy) &&
      !interactions.requiresApprovalReview?.(kind, request.toolCall),
    interactions,
    signal,
  });
}

function isTaskPermission(toolCall: RequestPermissionRequest['toolCall']): boolean {
  return (
    ['task', 'subagent'].includes(acpToolName(toolCall).trim().toLowerCase()) ||
    typeof objectValue(toolCall.rawInput)?.subagent_type === 'string'
  );
}

export function openCodeElicitation(
  request: CreateElicitationRequest,
  interactions: ProviderInteractions,
  signal?: AbortSignal,
): Promise<CreateElicitationResponse> {
  return mcpElicitation(request, interactions, signal);
}
