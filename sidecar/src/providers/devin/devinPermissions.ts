import type {
  RequestPermissionRequest,
  RequestPermissionResponse,
} from '@agentclientprotocol/sdk/unstable';
import { objectValue, trimmedString } from '../../values.js';
import type { ProviderInteractions } from '../interactions.js';
import { acpToolName } from '../acp/acpEvents.js';
import {
  acpPermissionKind,
  acpPermissionSignature,
  resolveAcpPermissionApproval,
} from '../acp/acpPermissions.js';

export function devinPermission(
  appSessionId: string,
  request: RequestPermissionRequest,
  interactions: ProviderInteractions,
  signal: AbortSignal,
): Promise<RequestPermissionResponse> {
  const options = request.options.filter((option) => option.optionId.trim() !== 'plan_bypass');
  const toolName = acpToolName(request.toolCall, 'cognition.ai/inferenceToolName');
  const kind = acpPermissionKind(request.toolCall.kind);
  const plan = kind === 'spec' ? extractSpecPlan(request.toolCall) : undefined;
  return resolveAcpPermissionApproval({
    provider: 'devin',
    appSessionId,
    toolCall: request.toolCall,
    options,
    kind,
    confirmationType: kind === 'spec' ? 'exit_spec_mode' : kind,
    title: toolName,
    detail: plan ?? JSON.stringify(request.toolCall.rawInput ?? request.toolCall.title ?? ''),
    ...(plan ? { plan } : {}),
    signature: acpPermissionSignature('devin', toolName, request.toolCall),
    interactions,
    signal,
  });
}

function extractSpecPlan(toolCall: RequestPermissionRequest['toolCall']): string | undefined {
  const inline = trimmedString(objectValue(toolCall.rawInput)?.plan);
  if (inline) return inline;
  return trimmedString(
    (toolCall.content ?? [])
      .flatMap((item) =>
        item.type === 'content' && item.content.type === 'text' ? [item.content.text] : [],
      )
      .join('\n'),
  );
}
