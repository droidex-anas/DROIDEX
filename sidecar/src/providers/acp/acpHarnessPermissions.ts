import type {
  RequestPermissionRequest,
  RequestPermissionResponse,
  ToolCallUpdate,
} from '@agentclientprotocol/sdk/unstable';
import type { Autonomy, SessionInteractionMode } from '@droidex/protocol';
import { permissionTarget } from '../../automations/permissionPolicy.js';
import { sessionsToolDisplay } from '../../sessionsMcpPolicy.js';
import { objectValue, trimmedString } from '../../values.js';
import type { ProviderInteractions } from '../interactions.js';
import { acpToolName } from './acpEvents.js';
import type { AcpProviderKind } from './acpForkSeed.js';
import { deletesFiles, type HarnessCall } from './acpHarnessTools.js';
import {
  ACP_CANCELLED_PERMISSION,
  acpAutonomyAllows,
  acpPermissionKind,
  acpPermissionSignature,
  rejectAcpPermission,
  resolveAcpPermissionApproval,
} from './acpPermissions.js';

interface HarnessPermissionContext {
  provider: AcpProviderKind;
  appSessionId: string;
  autonomy: Autonomy;
  interactionMode: SessionInteractionMode;
  /** The call the request is about, as the harness announced it. */
  announced: ToolCallUpdate | undefined;
  /** The same call in the harness's own words. */
  call: HarnessCall;
  interactions: ProviderInteractions;
  signal: AbortSignal;
}

export async function harnessPermission(
  request: RequestPermissionRequest,
  context: HarnessPermissionContext,
): Promise<RequestPermissionResponse> {
  const { provider, autonomy, interactionMode, announced, call, interactions, signal } = context;
  if (signal.aborted || !interactions.isActive()) return ACP_CANCELLED_PERMISSION;
  const toolCall = withAnnounced(request.toolCall, announced);
  const kind = acpPermissionKind(toolCall.kind);
  if (interactionMode === 'spec' && (kind === 'edit' || kind === 'exec'))
    return rejectAcpPermission(request.options);
  const owned = kind === 'other' ? call.owned : undefined;
  const input = toolCall.rawInput;
  const args = objectValue(input);
  const display =
    owned && args
      ? sessionsToolDisplay(owned.serverName, owned.toolName, args, interactions.sessionFolder?.())
      : undefined;
  const plan = kind === 'spec' ? planText(toolCall) : undefined;
  // DROIDEX's own tools stay with the app's policy, which still asks about some.
  // Nor does a call go ahead unasked before the harness has said which tool it is for.
  const isKnown = !call.dispatch || call.dispatch.target !== undefined;
  const allowed =
    !owned &&
    isKnown &&
    acpAutonomyAllows(kind, autonomy) &&
    (autonomy === 'high' || autonomy === 'bypass' || !deletesFiles(toolCall));
  const answer = await resolveAcpPermissionApproval({
    appSessionId: context.appSessionId,
    toolCall,
    options: withoutUnattended(request.options),
    kind,
    confirmationType: kind === 'spec' ? 'exit_spec_mode' : kind,
    title: display?.title ?? acpToolName(toolCall),
    detail: plan ?? display?.detail ?? JSON.stringify(input ?? toolCall.title ?? ''),
    ...(plan ? { plan } : {}),
    // Its own words tell apart tools the feed draws alike, and an MCP server from its tool.
    signature: owned
      ? acpPermissionSignature(provider, `${owned.serverName}__${owned.toolName}`, toolCall)
      : acpPermissionSignature(
          provider,
          call.name ?? acpToolName(toolCall),
          toolCall,
          input == null ? undefined : [call.input, input],
        ),
    ...(owned ? { mcpTools: [permissionTarget(owned, input)] } : {}),
    autoApprove: allowed && !interactions.requiresApprovalReview?.(kind, toolCall),
    asksEveryTime: true,
    interactions,
    signal,
  });
  // Declining one step is not the end of the turn, which "cancelled" would say.
  const declined = answer.outcome.outcome === 'cancelled' && !signal.aborted;
  return declined && interactions.isActive() ? rejectAcpPermission(request.options) : answer;
}

/** The request often leaves out what the call it is about already said. */
function withAnnounced(asked: ToolCallUpdate, announced: ToolCallUpdate = asked): ToolCallUpdate {
  return {
    ...asked,
    kind: asked.kind ?? announced.kind,
    title: asked.title ?? announced.title,
    rawInput: asked.rawInput ?? announced.rawInput,
    content: asked.content ?? announced.content,
    locations: asked.locations ?? announced.locations,
  };
}

/** "Allow once" can also be offered as running with every approval off from then on. */
function withoutUnattended(options: RequestPermissionRequest['options']) {
  const unattended = /auto.?(?:pilot|approve|accept)|bypass|yolo|always|allow.?all/i;
  return options.filter(
    ({ kind, optionId, name }) => kind !== 'allow_once' || !unattended.test(`${optionId} ${name}`),
  );
}

function planText({ rawInput, content }: ToolCallUpdate): string | undefined {
  const text = (content ?? []).flatMap((item) =>
    item.type === 'content' && item.content.type === 'text' ? [item.content.text] : [],
  );
  return trimmedString(objectValue(rawInput)?.plan) ?? trimmedString(text.join('\n'));
}
