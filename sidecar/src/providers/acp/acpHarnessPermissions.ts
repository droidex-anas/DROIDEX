import { resolve } from 'node:path';
import type {
  RequestPermissionRequest,
  RequestPermissionResponse,
} from '@agentclientprotocol/sdk/unstable';
import type { Autonomy, SessionInteractionMode } from '@droidex/protocol';
import { permissionTarget } from '../../automations/permissionPolicy.js';
import { sessionsToolDisplay } from '../../sessionsMcpPolicy.js';
import { isPathInside } from '../../usage/isPathInside.js';
import { objectValue, trimmedString } from '../../values.js';
import type { ProviderInteractions } from '../interactions.js';
import type { AcpProviderKind } from './acpForkSeed.js';
import { isGated, isReadOnlyRole, type HarnessApprovals, type HarnessRole } from './acpHarness.js';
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
import { isReadOnlyCommand } from './readOnlyCommand.js';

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

/** A lead works through its tools alone, and on some harnesses has to read how to call them. */
function readsToolGuide(call: HarnessCall, guides: string | undefined): boolean {
  const file = trimmedString(objectValue(callInput(call))?.file_path);
  return !!guides && !!file && call.kind === 'read' && isPathInside(guides, resolve(file));
}

/**
 * What a chat's role settles about a step by itself. Nothing, for DROIDEX's own tools and
 * for a step that the gates or the user decide.
 */
export function roleDecision(
  role: HarnessRole,
  call: HarnessCall,
  approvals: Pick<HarnessApprovals, 'innerTools' | 'toolGuides'> | undefined,
): 'run' | 'refuse' | undefined {
  const { projectRole, botTools } = role;
  const { kind, name, owned } = call;
  if (owned || !isGated(role)) return undefined;
  if (projectRole === 'lead') return readsToolGuide(call, approvals?.toolGuides) ? 'run' : 'refuse';
  if (name && approvals?.innerTools.has(name)) return 'run';
  if (projectRole === 'worker') return undefined;
  if (kind === 'read' || kind === 'search' || (botTools && kind === 'fetch')) return 'run';
  if (!isReadOnlyRole(role)) return undefined;
  // Some harnesses list and search files only through the shell.
  const command = kind === 'execute' ? objectValue(callInput(call))?.command : undefined;
  return typeof command === 'string' && isReadOnlyCommand(command) ? 'run' : 'refuse';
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
  const settled = isSettled(call);
  const toolCall = {
    ...request.toolCall,
    kind: call.kind,
    // The gates go by these, so a call that does not say what it runs gets neither.
    name: settled ? harnessToolName(call) : undefined,
    title: settled ? title : undefined,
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
    settled &&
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
    signature: settled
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
