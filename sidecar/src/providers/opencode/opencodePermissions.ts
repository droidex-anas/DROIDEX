import { createHash } from 'node:crypto';
import type {
  CreateElicitationRequest,
  CreateElicitationResponse,
  ElicitationPropertySchema,
  RequestPermissionRequest,
  RequestPermissionResponse,
} from '@agentclientprotocol/sdk/unstable';
import type {
  Autonomy,
  PermissionKind,
  PermissionOutcome,
  SessionInteractionMode,
  SessionQuestion,
} from '@droidex/protocol';
import { nextInteractionRequestId, type ProviderInteractions } from '../interactions.js';
import { openCodeToolName } from './opencodeEvents.js';
import { isOpenCodeProvider } from './opencodeKind.js';

function directMcpTool(
  toolCall: RequestPermissionRequest['toolCall'],
  ownedServerAliases: ReadonlyMap<string, string> | undefined,
): { serverName: string; toolName: string } | undefined {
  if (!ownedServerAliases) return undefined;
  for (const candidate of [toolCall.name, toolCall.title]) {
    if (typeof candidate !== 'string') continue;
    for (const [alias, serverName] of ownedServerAliases) {
      const prefix = `${alias}_`;
      if (candidate.startsWith(prefix) && candidate.length > prefix.length)
        return { serverName, toolName: candidate.slice(prefix.length) };
    }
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
  if (
    isTaskPermission(request.toolCall) ||
    (control.interactionMode === 'spec' && isMutatingKind(request.toolCall.kind))
  )
    return rejectedPermission(request.options);
  const kind = permissionKind(request.toolCall.kind);
  const toolSignature = signature(request.toolCall);
  const mcpTool = directMcpTool(request.toolCall, control.ownedServerAliases);
  const outcome = autonomyAllows(kind, control.autonomy)
    ? 'proceed_once'
    : await interactions.requestApproval({
        request: {
          appSessionId,
          requestId: nextInteractionRequestId(),
          kind,
          title: request.toolCall.title ?? openCodeToolName(request.toolCall),
          detail: JSON.stringify(request.toolCall.rawInput ?? request.toolCall.title ?? ''),
          canAlwaysAllow:
            Boolean(toolSignature) &&
            request.options.some((option) => option.kind === 'allow_always'),
          raw: request.toolCall,
        },
        confirmationType: kind,
        ...(toolSignature ? { signature: toolSignature } : {}),
        ...(mcpTool ? { mcpTools: [mcpTool] } : {}),
        signal,
        canApproveFor: (actor) =>
          isOpenCodeProvider(actor.provider) && autonomyAllows(kind, actor.autonomy),
      });
  if (outcome === 'cancel' || isCancelled()) return cancelled;
  const option = permissionOption(request.options, outcome);
  return option ? { outcome: { outcome: 'selected', optionId: option.optionId } } : cancelled;
}

function isTaskPermission(toolCall: RequestPermissionRequest['toolCall']): boolean {
  if (openCodeToolName(toolCall).trim().toLowerCase() === 'task') return true;
  const input = toolCall.rawInput;
  return (
    typeof input === 'object' &&
    input !== null &&
    !Array.isArray(input) &&
    typeof (input as { subagent_type?: unknown }).subagent_type === 'string'
  );
}

function isMutatingKind(kind: RequestPermissionRequest['toolCall']['kind']): boolean {
  return kind === 'edit' || kind === 'delete' || kind === 'move' || kind === 'execute';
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

export async function openCodeElicitation(
  request: CreateElicitationRequest,
  interactions: ProviderInteractions,
): Promise<CreateElicitationResponse> {
  if (request.mode !== 'form' || !interactions.isActive()) return { action: 'cancel' };
  const requested = (
    request as { requestedSchema?: { properties?: Record<string, ElicitationPropertySchema> } }
  ).requestedSchema;
  const entries = Object.entries(requested?.properties ?? {});
  const questions = entries.flatMap(([key, schema], index): SessionQuestion['questions'] => {
    const options = schemaOptions(schema);
    const question = typeof schema.title === 'string' ? schema.title : key;
    return [
      {
        index,
        question,
        ...(request.message ? { header: request.message } : {}),
        ...(schema.type === 'array' ? { multiSelect: true } : {}),
        options,
      },
    ];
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
  const record = schema as unknown as Record<string, unknown>;
  const titled = (Array.isArray(record.oneOf) ? record.oneOf : undefined) as
    | { const?: unknown; title?: string; description?: string }[]
    | undefined;
  if (titled) return titledOptions(titled);
  const strings = Array.isArray(record.enum) ? record.enum : [];
  if (strings.length > 0) return stringOptions(strings);
  if (schema.type !== 'array' || typeof schema.items !== 'object' || schema.items === null)
    return [];
  const items = schema.items as unknown as Record<string, unknown>;
  const itemTitled = (Array.isArray(items.anyOf) ? items.anyOf : undefined) as
    | { const?: unknown; title?: string; description?: string }[]
    | undefined;
  if (itemTitled) return titledOptions(itemTitled);
  return stringOptions(Array.isArray(items.enum) ? items.enum : []);
}

function titledOptions(
  options: { const?: unknown; title?: string; description?: string }[],
): { label: string; description?: string }[] {
  return options.flatMap((option) =>
    typeof option.const === 'string'
      ? [
          {
            label: option.const,
            ...((option.description ??
            (option.title && option.title !== option.const ? option.title : undefined))
              ? { description: option.description ?? option.title }
              : {}),
          },
        ]
      : [],
  );
}

function stringOptions(values: unknown[]): { label: string }[] {
  return values
    .filter((value): value is string => typeof value === 'string')
    .map((label) => ({ label }));
}
