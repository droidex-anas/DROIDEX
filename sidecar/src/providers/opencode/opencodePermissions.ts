import { createHash } from 'node:crypto';
import type {
  CreateElicitationRequest,
  CreateElicitationResponse,
  ElicitationPropertySchema,
  RequestPermissionRequest,
  RequestPermissionResponse,
} from '@agentclientprotocol/sdk/unstable';
import type { PermissionKind, PermissionOutcome, SessionQuestion } from '@droidex/protocol';
import { nextInteractionRequestId, type ProviderInteractions } from '../interactions.js';
import { openCodeToolName } from './opencodeEvents.js';
import { isOpenCodeProvider } from './opencodeKind.js';

function signature(toolCall: RequestPermissionRequest['toolCall']): string | undefined {
  if (toolCall.rawInput == null) return undefined;
  const action = JSON.stringify({
    kind: toolCall.kind,
    input: toolCall.rawInput,
    locations: toolCall.locations,
    content: toolCall.content,
  });
  return `opencode::${openCodeToolName(toolCall)}::${createHash('sha256').update(action).digest('hex')}`;
}

export async function openCodePermission(
  appSessionId: string,
  request: RequestPermissionRequest,
  interactions: ProviderInteractions,
  signal: AbortSignal,
): Promise<RequestPermissionResponse> {
  const cancelled: RequestPermissionResponse = { outcome: { outcome: 'cancelled' } };
  const isCancelled = () => signal.aborted || !interactions.isActive();
  if (isCancelled()) return cancelled;
  let kind: PermissionKind = 'other';
  if (request.toolCall.kind === 'edit') kind = 'edit';
  else if (request.toolCall.kind === 'execute') kind = 'exec';
  const toolSignature = signature(request.toolCall);
  const outcome = await interactions.requestApproval({
    request: {
      appSessionId,
      requestId: nextInteractionRequestId(),
      kind,
      title: request.toolCall.title ?? openCodeToolName(request.toolCall),
      detail: JSON.stringify(request.toolCall.rawInput ?? request.toolCall.title ?? ''),
      canAlwaysAllow:
        Boolean(toolSignature) && request.options.some((option) => option.kind === 'allow_always'),
      raw: request.toolCall,
    },
    confirmationType: kind,
    ...(toolSignature ? { signature: toolSignature } : {}),
    signal,
    canApproveFor: (actor) =>
      isOpenCodeProvider(actor.provider) &&
      ((kind !== 'exec' && actor.autonomy !== 'off') ||
        (kind === 'exec' && actor.autonomy === 'high')),
  });
  const cancelledOutcome: PermissionOutcome = 'cancel';
  if (outcome === cancelledOutcome) return cancelled;
  if (isCancelled()) return cancelled;
  let preferred = 'reject_once';
  if (outcome === 'proceed_always') preferred = 'allow_always';
  else if (outcome.startsWith('proceed')) preferred = 'allow_once';
  const option =
    request.options.find((value) => value.kind === preferred) ??
    (preferred === 'allow_always'
      ? request.options.find((value) => value.kind === 'allow_once')
      : undefined);
  return option ? { outcome: { outcome: 'selected', optionId: option.optionId } } : cancelled;
}

export async function openCodeElicitation(
  request: CreateElicitationRequest,
  interactions: ProviderInteractions,
): Promise<CreateElicitationResponse> {
  if (!('requestedSchema' in request) || !interactions.isActive()) return { action: 'cancel' };
  const requested = (
    request as { requestedSchema?: { properties?: Record<string, ElicitationPropertySchema> } }
  ).requestedSchema;
  const entries = Object.entries(requested?.properties ?? {});
  const questions = entries.flatMap(([key, schema], index): SessionQuestion['questions'] => {
    const property = schema;
    const options = schemaOptions(property);
    const question = typeof property.title === 'string' ? property.title : key;
    return [
      {
        index,
        question,
        ...(request.message ? { header: request.message } : {}),
        ...(property.type === 'array' ? { multiSelect: true } : {}),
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
    const property = schema;
    if (property.type === 'array') content[key] = values;
    else if (values.length > 0) {
      const value = values[0];
      if (property.type === 'number' || property.type === 'integer') content[key] = Number(value);
      else if (property.type === 'boolean') content[key] = value === 'true';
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
