import { createHash } from 'node:crypto';
import type {
  RequestPermissionRequest,
  RequestPermissionResponse,
} from '@agentclientprotocol/sdk/unstable';
import {
  isRecord,
  type Autonomy,
  type PermissionKind,
  type PermissionOutcome,
} from '@droidex/protocol';
import {
  nextInteractionRequestId,
  type ProviderApprovalRequest,
  type ProviderInteractions,
} from '../interactions.js';
import { sessionsGrantScope } from '../../sessionsMcpPolicy.js';
import type { AcpProviderKind } from './acpForkSeed.js';

export const ACP_CANCELLED_PERMISSION: RequestPermissionResponse = {
  outcome: { outcome: 'cancelled' },
};

export function acpPermissionKind(
  kind: RequestPermissionRequest['toolCall']['kind'],
): PermissionKind {
  if (kind === 'edit' || kind === 'delete' || kind === 'move') return 'edit';
  if (kind === 'execute') return 'exec';
  if (kind === 'switch_mode') return 'spec';
  return 'other';
}

export function acpAutonomyAllows(kind: PermissionKind, autonomy: Autonomy): boolean {
  if (autonomy === 'bypass') return kind !== 'spec';
  return (kind === 'edit' && autonomy !== 'off') || (kind === 'exec' && autonomy === 'high');
}

export function acpPermissionSignature(
  provider: AcpProviderKind,
  toolName: string,
  toolCall: RequestPermissionRequest['toolCall'],
  input = toolCall.rawInput,
): string | undefined {
  if (toolCall.kind === 'switch_mode' || input == null) return undefined;
  const action = JSON.stringify({
    kind: toolCall.kind,
    input,
    locations: toolCall.locations,
    content: toolCall.content,
  });
  return `${provider}::${toolName}::${createHash('sha256').update(action).digest('hex')}`;
}

export function rejectAcpPermission(
  options: RequestPermissionRequest['options'],
): RequestPermissionResponse {
  const option = options.find((value) => value.kind === 'reject_once');
  return option
    ? { outcome: { outcome: 'selected', optionId: option.optionId } }
    : ACP_CANCELLED_PERMISSION;
}

export function selectAcpPermissionOption(
  options: RequestPermissionRequest['options'],
  outcome: PermissionOutcome,
): RequestPermissionResponse {
  let preferred = 'reject_once';
  if (outcome === 'proceed_always') preferred = 'allow_always';
  else if (outcome.startsWith('proceed')) preferred = 'allow_once';
  const option =
    options.find((value) => value.kind === preferred) ??
    (preferred === 'allow_always'
      ? options.find((value) => value.kind === 'allow_once')
      : undefined);
  return option
    ? { outcome: { outcome: 'selected', optionId: option.optionId } }
    : ACP_CANCELLED_PERMISSION;
}

interface AcpPermissionApprovalOptions {
  appSessionId: string;
  toolCall: RequestPermissionRequest['toolCall'];
  options: RequestPermissionRequest['options'];
  kind: PermissionKind;
  confirmationType: ProviderApprovalRequest['confirmationType'];
  title: string;
  detail: string;
  plan?: string;
  signature?: string;
  mcpTools?: ProviderApprovalRequest['mcpTools'];
  autoApprove?: boolean;
  /** Never answers "always", so the harness keeps asking and only DROIDEX remembers. */
  asksEveryTime?: boolean;
  interactions: ProviderInteractions;
  signal: AbortSignal;
}

export async function resolveAcpPermissionApproval(
  params: AcpPermissionApprovalOptions,
): Promise<RequestPermissionResponse> {
  const isCancelled = () => params.signal.aborted || !params.interactions.isActive();
  if (isCancelled()) return ACP_CANCELLED_PERMISSION;
  const asksEachUse = params.mcpTools?.some(
    ({ serverName, toolName, input }) =>
      isRecord(input) && sessionsGrantScope(serverName, toolName, input) === '',
  );
  const canAlwaysAllow =
    Boolean(params.signature) &&
    !asksEachUse &&
    (params.asksEveryTime === true ||
      params.options.some((option) => option.kind === 'allow_always'));
  const outcome = params.autoApprove
    ? 'proceed_once'
    : await params.interactions.requestApproval({
        request: {
          appSessionId: params.appSessionId,
          requestId: nextInteractionRequestId(),
          kind: params.kind,
          title: params.title,
          detail: params.detail,
          ...(params.plan ? { plan: params.plan } : {}),
          canAlwaysAllow,
          raw: params.toolCall,
        },
        confirmationType: params.confirmationType,
        ...(canAlwaysAllow && params.signature ? { signature: params.signature } : {}),
        ...(params.mcpTools ? { mcpTools: params.mcpTools } : {}),
        signal: params.signal,
      });
  if (isCancelled() || outcome === 'cancel') return ACP_CANCELLED_PERMISSION;
  return selectAcpPermissionOption(
    params.options,
    outcome === 'proceed_always' && (params.asksEveryTime === true || !canAlwaysAllow)
      ? 'proceed_once'
      : outcome,
  );
}
