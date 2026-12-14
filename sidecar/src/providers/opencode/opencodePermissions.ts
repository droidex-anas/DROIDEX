import { permissionTarget } from '../../automations/permissionPolicy.js';
import { createHash } from 'node:crypto';
import type {
  CreateElicitationRequest,
  CreateElicitationResponse,
  RequestPermissionRequest,
  RequestPermissionResponse,
} from '@agentclientprotocol/sdk/unstable';
import type {
  Autonomy,
  PermissionKind,
  PermissionOutcome,
  SessionInteractionMode,
} from '@droidex/protocol';
import { mcpElicitation } from '../mcpElicitation.js';
import { nextInteractionRequestId, type ProviderInteractions } from '../interactions.js';
import { sessionsToolDisplay } from '../../sessionsMcpPolicy.js';
import { objectValue } from '../../values.js';
import { openCodeToolName } from './opencodeEvents.js';
import { isOpenCodeProvider } from './opencodeKind.js';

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

function signature(toolCall: RequestPermissionRequest['toolCall']): string | undefined {
  if (toolCall.kind === 'switch_mode' || toolCall.rawInput == null) return undefined;
  const action = JSON.stringify({
    kind: toolCall.kind,
    input: toolCall.rawInput,
    locations: toolCall.locations,
    content: toolCall.content,
  });
  const digest = createHash('sha256').update(action).digest('hex');
  return `opencode::${openCodeToolName(toolCall)}::${digest}`;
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
  const cancelled: RequestPermissionResponse = { outcome: { outcome: 'cancelled' } };
  const isCancelled = () => signal.aborted || !interactions.isActive();
  if (isCancelled()) return cancelled;
  const kind = permissionKind(request.toolCall.kind);
  const files = objectValue(request.toolCall.rawInput)?.files;
  const patchDeletes =
    kind === 'edit' &&
    Array.isArray(files) &&
    files.some((entry: unknown) => {
      const file = objectValue(entry);
      return file?.type === 'delete' || file?.action === 'delete';
    });
  const allows = (autonomy: Autonomy) =>
    autonomyAllows(kind, autonomy) && (!patchDeletes || autonomy === 'high');
  if (
    isTaskPermission(request.toolCall) ||
    (control.interactionMode === 'spec' && isMutatingPermission(kind))
  )
    return rejectedPermission(request.options);
  const toolSignature = signature(request.toolCall);
  const mcpTool = directMcpTool(request.toolCall, control.ownedServerAliases);
  const input = request.toolCall.rawInput;
  const display =
    mcpTool && input && typeof input === 'object' && !Array.isArray(input)
      ? sessionsToolDisplay(
          mcpTool.serverName,
          mcpTool.toolName,
          { ...input },
          interactions.sessionFolder?.(),
        )
      : null;
  const outcome =
    allows(control.autonomy) && !interactions.requiresApprovalReview?.(kind, request.toolCall)
      ? 'proceed_once'
      : await interactions.requestApproval({
          request: {
            appSessionId,
            requestId: nextInteractionRequestId(),
            kind,
            title: display?.title ?? request.toolCall.title ?? openCodeToolName(request.toolCall),
            detail: display?.detail ?? JSON.stringify(input ?? request.toolCall.title ?? ''),
            canAlwaysAllow:
              Boolean(toolSignature) &&
              request.options.some((option) => option.kind === 'allow_always'),
            raw: request.toolCall,
          },
          confirmationType: kind,
          ...(toolSignature ? { signature: toolSignature } : {}),
          ...(mcpTool ? { mcpTools: [permissionTarget(mcpTool, input)] } : {}),
          signal,
          canApproveFor: (actor) => isOpenCodeProvider(actor.provider) && allows(actor.autonomy),
        });
  if (outcome === 'cancel' || isCancelled()) return cancelled;
  const option = permissionOption(request.options, outcome);
  return option ? { outcome: { outcome: 'selected', optionId: option.optionId } } : cancelled;
}

function isTaskPermission(toolCall: RequestPermissionRequest['toolCall']): boolean {
  if (['task', 'subagent'].includes(openCodeToolName(toolCall).trim().toLowerCase())) return true;
  const input = toolCall.rawInput;
  return (
    typeof input === 'object' &&
    input !== null &&
    !Array.isArray(input) &&
    typeof (input as { subagent_type?: unknown }).subagent_type === 'string'
  );
}

function rejectedPermission(
  options: RequestPermissionRequest['options'],
): RequestPermissionResponse {
  const option = options.find((value) => value.kind === 'reject_once');
  return option
    ? { outcome: { outcome: 'selected', optionId: option.optionId } }
    : { outcome: { outcome: 'cancelled' } };
}

function permissionKind(kind: RequestPermissionRequest['toolCall']['kind']): PermissionKind {
  if (kind === 'edit' || kind === 'delete' || kind === 'move') return 'edit';
  if (kind === 'execute') return 'exec';
  if (kind === 'switch_mode') return 'spec';
  return 'other';
}

function isMutatingPermission(kind: PermissionKind): boolean {
  return kind === 'edit' || kind === 'exec';
}

function autonomyAllows(kind: PermissionKind, autonomy: Autonomy): boolean {
  return (kind === 'edit' && autonomy !== 'off') || (kind === 'exec' && autonomy === 'high');
}

function permissionOption(
  options: RequestPermissionRequest['options'],
  outcome: PermissionOutcome,
): RequestPermissionRequest['options'][number] | undefined {
  if (outcome === 'proceed_always')
    return (
      options.find((option) => option.kind === 'allow_always') ??
      options.find((option) => option.kind === 'allow_once')
    );
  if (outcome.startsWith('proceed')) return options.find((option) => option.kind === 'allow_once');
  return options.find((option) => option.kind === 'reject_once');
}

export function openCodeElicitation(
  request: CreateElicitationRequest,
  interactions: ProviderInteractions,
  signal?: AbortSignal,
): Promise<CreateElicitationResponse> {
  return mcpElicitation(request, interactions, signal);
}
