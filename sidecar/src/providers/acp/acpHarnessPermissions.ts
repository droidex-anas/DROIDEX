import type {
  RequestPermissionRequest,
  RequestPermissionResponse,
} from '@agentclientprotocol/sdk/unstable';
import type { Autonomy, SessionInteractionMode } from '@droidex/protocol';
import { permissionTarget } from '../../automations/permissionPolicy.js';
import { sessionsToolDisplay } from '../../sessionsMcpPolicy.js';
import { objectValue, trimmedString } from '../../values.js';
import type { ProviderInteractions } from '../interactions.js';
import type { AcpProviderKind } from './acpForkSeed.js';
import { callInput, harnessToolName, isSettled, type HarnessCall } from './acpHarnessTools.js';
import {
  ACP_CANCELLED_PERMISSION,
  acpAutonomyAllows,
  acpPermissionKind,
  acpPermissionSignature,
  rejectAcpPermission,
  resolveAcpPermissionApproval,
  selectAcpPermissionOption,
} from './acpPermissions.js';

interface HarnessPermissionContext {
  provider: AcpProviderKind;
  appSessionId: string;
  autonomy: Autonomy;
  interactionMode: SessionInteractionMode;
  /** All the harness has said of the call, this request included. */
  call: HarnessCall;
  interactions: ProviderInteractions;
  signal: AbortSignal;
}

export async function harnessPermission(
  request: RequestPermissionRequest,
  context: HarnessPermissionContext,
): Promise<RequestPermissionResponse> {
  const { provider, autonomy, interactionMode, call, interactions, signal } = context;
  if (signal.aborted || !interactions.isActive()) return ACP_CANCELLED_PERMISSION;
  const kind = acpPermissionKind(call.kind);
  if (interactionMode === 'spec' && (kind === 'edit' || kind === 'exec'))
    return rejectAcpPermission(request.options);
  const input = callInput(call) ?? call.change;
  const { title, content, locations, owned } = call;
  const toolCall = {
    ...request.toolCall,
    kind: call.kind,
    title,
    content,
    locations,
    rawInput: input,
  };
  const args = objectValue(input);
  const display =
    owned && args
      ? sessionsToolDisplay(owned.serverName, owned.toolName, args, interactions.sessionFolder?.())
      : undefined;
  const target = owned && permissionTarget(owned, input);
  // The app's policy reads these arguments, so it only decides on ones the harness gave.
  const isJudged = target && (!('input' in target) || input !== undefined);
  const plan = kind === 'spec' ? planText(call) : undefined;
  // DROIDEX's own tools stay with the app's policy, which still asks about some.
  const allowed =
    !owned &&
    isSettled(call) &&
    acpAutonomyAllows(kind, autonomy) &&
    (autonomy === 'high' || autonomy === 'bypass' || !call.deletes);
  const called = typeof call.target === 'object' ? call.target : undefined;
  // The harness's own name tells apart tools the feed draws alike. The model can
  // write the title, so it is the last resort.
  const signedName = owned
    ? `${owned.serverName}__${owned.toolName}`
    : (call.name ?? harnessToolName(call) ?? title ?? 'Tool');
  const answer = await resolveAcpPermissionApproval({
    appSessionId: context.appSessionId,
    toolCall,
    options: withoutUnattended(request.options),
    kind,
    confirmationType: kind === 'spec' ? 'exit_spec_mode' : kind,
    title: display?.title ?? owned?.toolName ?? called?.name ?? title ?? call.name ?? 'Tool',
    detail: plan ?? display?.detail ?? JSON.stringify(input ?? call.input ?? title ?? ''),
    ...(plan ? { plan } : {}),
    signature: isSettled(call)
      ? acpPermissionSignature(
          provider,
          signedName,
          toolCall,
          called && !owned && input != null ? [called.id, input] : input,
        )
      : undefined,
    ...(isJudged ? { mcpTools: [target] } : {}),
    autoApprove: allowed && !interactions.requiresApprovalReview?.(kind, toolCall),
    asksEveryTime: true,
    interactions,
    signal,
  });
  // Declining one step is not the end of the turn, which "cancelled" would say.
  const declined = answer.outcome.outcome === 'cancelled' && !signal.aborted;
  return declined && interactions.isActive() ? rejectAcpPermission(request.options) : answer;
}

export function allowOnce({ options }: RequestPermissionRequest): RequestPermissionResponse {
  return selectAcpPermissionOption(withoutUnattended(options), 'proceed_once');
}

/** "Allow once" can also be offered as running with every approval off from then on. */
function withoutUnattended(options: RequestPermissionRequest['options']) {
  // Antigravity's plain "allow Allow" is not an "allow all".
  const unattended = /auto.?(?:pilot|approve|accept)|bypass|yolo|always|allow.?all(?!ow)/i;
  return options.filter(
    ({ kind, optionId, name }) => kind !== 'allow_once' || !unattended.test(`${optionId} ${name}`),
  );
}

function planText({ input, content }: HarnessCall): string | undefined {
  const text = (content ?? []).flatMap((item) =>
    item.type === 'content' && item.content.type === 'text' ? [item.content.text] : [],
  );
  return trimmedString(objectValue(input)?.plan) ?? trimmedString(text.join('\n'));
}
