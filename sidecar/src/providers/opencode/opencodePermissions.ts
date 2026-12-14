import { permissionTarget } from '../../automations/permissionPolicy.js';
import { createHash } from 'node:crypto';
import type {
  CreateElicitationRequest,
  CreateElicitationResponse,
  ElicitationPropertySchema,
  ElicitationSchema,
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

export async function openCodeElicitation(
  request: CreateElicitationRequest,
  interactions: ProviderInteractions,
): Promise<CreateElicitationResponse> {
  if (request.mode !== 'form' || !interactions.isActive()) return { action: 'cancel' };
  const requested = request.requestedSchema as ElicitationSchema | undefined;
  const required = new Set(requested?.required);
  const entries = Object.entries(requested?.properties ?? {});
  const fields: { key: string; schema: ElicitationPropertySchema; customKey?: string }[] = [];
  const questions: SessionQuestion['questions'] = [];
  for (let i = 0; i < entries.length; i++) {
    const [key, schema] = entries[i];
    const options = schemaOptions(schema);
    const next = entries.at(i + 1);
    let customKey: string | undefined;
    if (
      options.length &&
      next &&
      (next[0] === `${key}_custom` || next[0] === 'custom') &&
      !required.has(next[0]) &&
      next[1].type === 'string' &&
      !schemaOptions(next[1]).length
    ) {
      customKey = next[0];
      i++;
    }
    fields.push({ key, schema, customKey });
    const title = typeof schema.title === 'string' ? schema.title : '';
    const question = (typeof schema.description === 'string' && schema.description) || title || key;
    const header = [...new Set([request.message, title])]
      .filter((part) => part && part !== question)
      .join(': ');
    questions.push({
      index: questions.length,
      question,
      ...(header ? { header } : {}),
      ...(!required.has(key) ? { optional: true } : {}),
      ...(schema.type === 'array' ? { multiSelect: true } : {}),
      options,
    });
  }
  if (questions.length === 0) return { action: 'cancel' };
  const result = await interactions.requestQuestion(questions, (index, answer) => {
    const { question, options } = questions[index];
    const { key, schema, customKey } = fields[index];
    if (!required.has(key) && !answer.trim()) return;
    if (customKey && answer.trim()) return;
    const value = Number(answer);
    const invalidNumber =
      (schema.type === 'integer' || schema.type === 'number') &&
      (!answer.trim() ||
        !Number.isFinite(value) ||
        (schema.type === 'integer' && !Number.isInteger(value)) ||
        (typeof schema.minimum === 'number' && value < schema.minimum) ||
        (typeof schema.maximum === 'number' && value > schema.maximum));
    if (
      invalidNumber ||
      (schema.type === 'boolean' && !['true', 'false'].includes(answer)) ||
      (options.length && !options.some(({ label }) => label === answer))
    ) {
      const expected = options.length ? options.map(({ label }) => label).join(', ') : schema.type;
      throw new Error(`Invalid answer "${answer}" for "${question}". Expected ${expected}.`);
    }
  });
  if (result.cancelled || !interactions.isActive()) return { action: 'cancel' };
  const content: Record<string, string | number | boolean | string[]> = {};
  for (const answer of result.answers) {
    const { key, schema, customKey } = fields[answer.index];
    const values = [...answer.selected];
    const custom = answer.custom;
    if (custom?.trim() && !values.includes(custom)) {
      // Leads send even stock choices as typed answers.
      if (customKey && !questions[answer.index].options.some(({ label }) => label === custom)) {
        content[customKey] = custom;
        if (schema.type !== 'array' || !values.length) continue;
      } else values.push(custom);
    }
    if (!required.has(key) && !values.some((value) => value.trim())) continue;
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
