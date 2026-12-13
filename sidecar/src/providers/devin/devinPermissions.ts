import { createHash } from 'node:crypto';
import type {
  RequestPermissionRequest,
  RequestPermissionResponse,
  ToolCallUpdate,
} from '@agentclientprotocol/sdk/unstable';
import type { PermissionKind } from '@droidex/protocol';
import {
  permissionTarget,
  normalizeMcpServerName,
  splitNamespacedTool,
} from '../../automations/permissionPolicy.js';
import { sessionsToolDisplay } from '../../sessionsMcpPolicy.js';
import { objectValue, stringValue, trimmedString } from '../../values.js';
import { nextInteractionRequestId, type ProviderInteractions } from '../interactions.js';
import { devinToolName } from './devinEvents.js';

function mergeToolCall(toolCall: ToolCallUpdate, stored?: ToolCallUpdate): ToolCallUpdate {
  if (!stored) return toolCall;
  return {
    ...toolCall,
    kind: toolCall.kind ?? stored.kind,
    title: toolCall.title ?? stored.title,
    name: toolCall.name ?? stored.name,
    rawInput: toolCall.rawInput ?? stored.rawInput,
    locations: toolCall.locations ?? stored.locations,
    content: toolCall.content ?? stored.content,
    ...(stored._meta || toolCall._meta ? { _meta: { ...stored._meta, ...toolCall._meta } } : {}),
  };
}

function permissionKind(kind: ToolCallUpdate['kind'], rule?: string): PermissionKind {
  if (kind === 'edit' || kind === 'delete' || kind === 'move') return 'edit';
  if (kind === 'execute') return 'exec';
  if (kind === 'switch_mode') return 'spec';
  if (rule && /^Exec(?:\(|$)/.test(rule)) return 'exec';
  if (rule && /^(?:Edit|Write|NotebookEdit)(?:\(|$)/.test(rule)) return 'edit';
  return 'other';
}

function ownedMcpTool(
  toolCall: ToolCallUpdate,
  rule: string | undefined,
  ownedServerNames: readonly string[],
): { serverName: string; toolName: string } | undefined {
  const names = [
    toolCall.name,
    stringValue(toolCall._meta?.['cognition.ai/inferenceToolName']),
    rule,
  ];
  const targets = names.flatMap((name) =>
    name && /^mcp__/i.test(name) ? [splitNamespacedTool(name)] : [],
  );
  if (names.includes('mcp_call_tool')) {
    const input = objectValue(toolCall.rawInput);
    const serverName = trimmedString(input?.serverName);
    const toolName = trimmedString(input?.toolName);
    if (serverName && toolName) {
      const split = splitNamespacedTool(toolName, serverName);
      if (
        split.serverName &&
        normalizeMcpServerName(split.serverName) !== normalizeMcpServerName(serverName)
      )
        return undefined;
      targets.push({ serverName, toolName: split.toolName });
    }
  }
  const target = targets.at(0);
  if (!target?.serverName || !target.toolName) return undefined;
  const normalized = normalizeMcpServerName(target.serverName);
  if (
    targets.some(
      ({ serverName, toolName }) =>
        normalizeMcpServerName(serverName) !== normalized || toolName !== target.toolName,
    )
  )
    return undefined;
  const serverName = ownedServerNames.find((name) => normalizeMcpServerName(name) === normalized);
  return serverName ? { serverName, toolName: target.toolName } : undefined;
}

function permissionSignature(
  toolCall: ToolCallUpdate,
  title: string,
  input: unknown,
): string | undefined {
  if (toolCall.kind === 'switch_mode' || input == null) return undefined;
  const action = JSON.stringify({
    kind: toolCall.kind,
    input,
    locations: toolCall.locations,
    content: toolCall.content,
  });
  return `devin::${title}::${createHash('sha256').update(action).digest('hex')}`;
}

/** What the request acts on, or nothing when Devin sent nothing to show, so it is never allowed unread. */
function shownDetail(value: unknown): string {
  if (value === undefined || value === null || value === '') return '';
  if (Array.isArray(value) && value.length === 0) return '';
  return JSON.stringify(value);
}

export async function devinPermission(
  appSessionId: string,
  request: RequestPermissionRequest,
  interactions: ProviderInteractions,
  signal: AbortSignal,
  context?: { storedToolCall?: ToolCallUpdate; ownedServerNames?: readonly string[] },
): Promise<RequestPermissionResponse> {
  const cancelled: RequestPermissionResponse = { outcome: { outcome: 'cancelled' } };
  const isCancelled = () => signal.aborted || !interactions.isActive();
  if (isCancelled()) return cancelled;
  const options = request.options.filter((option) => option.optionId.trim() !== 'plan_bypass');
  const toolCall = mergeToolCall(request.toolCall, context?.storedToolCall);
  const rule = stringValue(toolCall._meta?.['cognition.ai/permissionRule']);
  const kind = permissionKind(toolCall.kind, rule);
  const name = devinToolName(toolCall);
  const title = name === 'Tool' ? (rule ?? name) : name;
  const rawObject = objectValue(toolCall.rawInput);
  const input = rawObject && Object.keys(rawObject).length === 0 ? undefined : toolCall.rawInput;
  const signature = permissionSignature(toolCall, title, input);
  const mcpTool =
    kind === 'other' && context?.ownedServerNames?.length
      ? ownedMcpTool(toolCall, rule, context.ownedServerNames)
      : undefined;
  const mcpInput = rawObject?.serverName ? rawObject.arguments : input;
  const mcpInputObject = mcpTool && objectValue(mcpInput);
  const display =
    mcpTool && mcpInputObject
      ? sessionsToolDisplay(
          mcpTool.serverName,
          mcpTool.toolName,
          mcpInputObject,
          interactions.sessionFolder?.(),
        )
      : undefined;
  const plan =
    kind === 'spec'
      ? (trimmedString(objectValue(toolCall.rawInput)?.plan) ??
        trimmedString(
          (toolCall.content ?? [])
            .flatMap((item) =>
              item.type === 'content' && item.content.type === 'text' ? [item.content.text] : [],
            )
            .join('\n'),
        ))
      : undefined;
  const canAlwaysAllow =
    Boolean(signature) && options.some((option) => option.kind === 'allow_always');
  const outcome = await interactions.requestApproval({
    request: {
      appSessionId,
      requestId: nextInteractionRequestId(),
      kind,
      title: display?.title ?? title,
      detail: plan ?? display?.detail ?? shownDetail(input ?? rule ?? toolCall.title),
      ...(plan ? { plan } : {}),
      canAlwaysAllow,
      raw: toolCall,
    },
    confirmationType: kind === 'spec' ? 'exit_spec_mode' : kind,
    ...(canAlwaysAllow && signature ? { signature } : {}),
    ...(mcpTool ? { mcpTools: [permissionTarget(mcpTool, mcpInput)] } : {}),
    signal,
    canApproveFor: (actor) =>
      actor.provider === 'devin' &&
      ((kind === 'edit' && actor.autonomy !== 'off') ||
        (kind === 'exec' && actor.autonomy === 'high')),
  });
  if (isCancelled() || outcome === 'cancel') return cancelled;
  let preferred = 'reject_once';
  if (outcome === 'proceed_always' && canAlwaysAllow) preferred = 'allow_always';
  else if (outcome.startsWith('proceed')) preferred = 'allow_once';
  const option =
    options.find((value) => value.kind === preferred) ??
    (preferred === 'allow_always'
      ? options.find((value) => value.kind === 'allow_once')
      : undefined);
  return option ? { outcome: { outcome: 'selected', optionId: option.optionId } } : cancelled;
}
