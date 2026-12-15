import type {
  CreateElicitationRequest,
  CreateElicitationResponse,
  ElicitationPropertySchema,
  RequestPermissionRequest,
  RequestPermissionResponse,
} from '@agentclientprotocol/sdk/unstable';
import type { Autonomy, SessionInteractionMode, SessionQuestion } from '@droidex/protocol';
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
  const kind = acpPermissionKind(request.toolCall.kind, true);
  if (
    isTaskPermission(request.toolCall) ||
    (control.interactionMode === 'spec' && (kind === 'edit' || kind === 'exec'))
  )
    return rejectAcpPermission(request.options);
  const toolName = acpToolName(request.toolCall);
  const mcpTool = directMcpTool(request.toolCall, control.ownedServerAliases);
  return resolveAcpPermissionApproval({
    provider: 'opencode',
    appSessionId,
    toolCall: request.toolCall,
    options: request.options,
    kind,
    confirmationType: kind,
    title: request.toolCall.title ?? toolName,
    detail: JSON.stringify(request.toolCall.rawInput ?? request.toolCall.title ?? ''),
    signature: acpPermissionSignature('opencode', toolName, request.toolCall),
    ...(mcpTool ? { mcpTools: [mcpTool] } : {}),
    autoApprove: acpAutonomyAllows(kind, control.autonomy),
    interactions,
    signal,
  });
}

function isTaskPermission(toolCall: RequestPermissionRequest['toolCall']): boolean {
  if (acpToolName(toolCall).trim().toLowerCase() === 'task') return true;
  const input = toolCall.rawInput;
  return (
    typeof input === 'object' &&
    input !== null &&
    !Array.isArray(input) &&
    typeof (input as { subagent_type?: unknown }).subagent_type === 'string'
  );
}

export async function openCodeElicitation(
  request: CreateElicitationRequest,
  interactions: ProviderInteractions,
): Promise<CreateElicitationResponse> {
  if (request.mode !== 'form' || !interactions.isActive()) return { action: 'cancel' };
  const requested = (
    request as { requestedSchema?: { properties?: Record<string, ElicitationPropertySchema> } }
  ).requestedSchema;
  const entries = Object.entries(requested?.properties ?? {});
  const questions = entries.map(([key, schema], index): SessionQuestion['questions'][number] => {
    const options = schemaOptions(schema);
    const question = typeof schema.title === 'string' ? schema.title : key;
    return {
      index,
      question,
      ...(request.message ? { header: request.message } : {}),
      ...(schema.type === 'array' ? { multiSelect: true } : {}),
      options,
    };
  });
  if (questions.length === 0) return { action: 'cancel' };
  const result = await interactions.requestQuestion(questions);
  if (result.cancelled || !interactions.isActive()) return { action: 'cancel' };
  const content: Record<string, string | number | boolean | string[]> = {};
  for (const answer of result.answers) {
    const entry = entries[answer.index];
    const [key, schema] = entry;
    const values = [...answer.selected, ...(answer.custom ? [answer.custom] : [])];
    if (schema.type === 'array') content[key] = values;
    else if (values.length > 0) {
      const value = values[0];
      if (['number', 'integer'].includes(schema.type)) content[key] = Number(value);
      else if (schema.type === 'boolean') content[key] = value === 'true';
      else content[key] = value;
    }
  }
  return { action: 'accept', content };
}

function schemaOptions(
  schema: ElicitationPropertySchema,
): { label: string; description?: string }[] {
  const direct = variantOptions(schema, 'oneOf');
  if (direct) return direct;
  if (schema.type !== 'array' || typeof schema.items !== 'object' || schema.items === null)
    return [];
  return variantOptions(schema.items as Record<string, unknown>, 'anyOf') ?? [];
}

// A titled union (oneOf/anyOf) wins over plain enum strings; absent both, the
// caller falls through to the next schema shape.
function variantOptions(
  record: Record<string, unknown>,
  unionKey: 'oneOf' | 'anyOf',
): { label: string; description?: string }[] | undefined {
  const union = record[unionKey];
  if (Array.isArray(union))
    return titledOptions(union as { const?: unknown; title?: string; description?: string }[]);
  const values = Array.isArray(record.enum) ? record.enum : [];
  return values.length > 0 ? stringOptions(values) : undefined;
}

function titledOptions(
  options: { const?: unknown; title?: string; description?: string }[],
): { label: string; description?: string }[] {
  return options.flatMap((option) => {
    if (typeof option.const !== 'string') return [];
    const fallback = option.title && option.title !== option.const ? option.title : undefined;
    const description = option.description ?? fallback;
    return [{ label: option.const, ...(description ? { description } : {}) }];
  });
}

function stringOptions(values: unknown[]): { label: string }[] {
  return values
    .filter((value): value is string => typeof value === 'string')
    .map((label) => ({ label }));
}
