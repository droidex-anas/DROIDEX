import type { SessionQuestion } from '@droidex/protocol';
import { objectValue } from '../values.js';
import type { ProviderInteractions } from './interactions.js';

type Field = Record<string, unknown>;
type Content = Record<string, string | number | boolean | string[]>;

function validLength(schema: Field | undefined, value: string) {
  return (
    (typeof schema?.minLength !== 'number' || value.length >= schema.minLength) &&
    (typeof schema?.maxLength !== 'number' || value.length <= schema.maxLength)
  );
}

export async function mcpElicitation(
  params: unknown,
  interactions: ProviderInteractions,
  signal?: AbortSignal,
): Promise<{ action: 'accept' | 'decline' | 'cancel'; content?: Content }> {
  const request = objectValue(params);
  if (!interactions.isActive() || typeof request?.message !== 'string') return { action: 'cancel' };
  // A text reply or Project lead cannot give consent for a browser flow we don't open.
  if (request.mode === 'url') return { action: 'cancel' };
  if (request.mode !== 'form' && request.mode !== 'openai/form' && request.mode !== 'openaiForm')
    return { action: 'cancel' };
  const requested = objectValue(request.requestedSchema);
  const properties = objectValue(requested?.properties);
  if (!properties) return { action: 'cancel' };
  const required = new Set<unknown>(Array.isArray(requested?.required) ? requested.required : []);
  const entries = Object.entries(properties);
  if (!entries.length) {
    if (required.size) return { action: 'cancel' };
    const result = await confirmElicitation(request.message, interactions, signal);
    return result.action === 'accept' ? { action: 'accept', content: {} } : result;
  }
  interface FormField {
    key: string;
    schema: Field;
  }
  const fields: (FormField & { customField?: FormField })[] = [];
  const questions: SessionQuestion['questions'] = [];
  for (let i = 0; i < entries.length; i++) {
    const [key, value] = entries[i];
    const schema = objectValue(value);
    if (!schema || typeof schema.type !== 'string') return { action: 'cancel' };
    const options = schemaOptions(schema);
    const next = entries.at(i + 1);
    const companion = objectValue(next?.[1]);
    let customField: FormField | undefined;
    if (
      options.length &&
      next?.[0] === `${key}_custom` &&
      !required.has(next[0]) &&
      companion?.type === 'string' &&
      !schemaOptions(companion).length
    ) {
      customField = { key: next[0], schema: companion };
      i++;
    }
    fields.push({ key, schema, customField });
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
  function isChoice(index: number, value: string) {
    return questions[index].options.some(({ label }) => label === value);
  }
  function validAnswer(index: number, value: string) {
    const { schema } = fields[index];
    const { options } = questions[index];
    if (!value.trim()) return false;
    if (options.length && !isChoice(index, value)) return false;
    if (schema.type === 'boolean') return value === 'true' || value === 'false';
    if (schema.type === 'number' || schema.type === 'integer') {
      const number = Number(value);
      return (
        Number.isFinite(number) &&
        (schema.type !== 'integer' || Number.isInteger(number)) &&
        (typeof schema.minimum !== 'number' || number >= schema.minimum) &&
        (typeof schema.maximum !== 'number' || number <= schema.maximum)
      );
    }
    if (schema.type === 'array') return validLength(objectValue(schema.items), value);
    return schema.type === 'string' && validLength(schema, value);
  }
  const result = await interactions.requestQuestion(
    questions,
    (index, answer) => {
      const { question, options } = questions[index];
      if (!required.has(fields[index].key) && !answer.trim()) return;
      const { customField } = fields[index];
      const valid =
        customField && !isChoice(index, answer)
          ? answer.trim().length > 0 && validLength(customField.schema, answer)
          : validAnswer(index, answer);
      if (!valid) {
        const expected = options.length
          ? options.map(({ label }) => label).join(', ')
          : String(fields[index].schema.type);
        throw new Error(`Invalid answer "${answer}" for "${question}". Expected ${expected}.`);
      }
    },
    signal,
  );
  if (result.cancelled || !interactions.isActive()) return { action: 'cancel' };
  const content: Content = {};
  const answered = new Set<string>();
  for (const { index, selected, custom } of result.answers) {
    const field = fields.at(index);
    if (!field || index < 0 || !Number.isInteger(index) || answered.has(field.key))
      return { action: 'cancel' };
    const { key, schema, customField } = field;
    const values = [...selected];
    if (custom?.trim() && !values.includes(custom)) {
      // Leads send even stock choices as typed answers.
      if (customField && !isChoice(index, custom)) {
        if (!validLength(customField.schema, custom)) return { action: 'cancel' };
        content[customField.key] = custom;
        answered.add(key);
      } else values.push(custom);
    }
    if (!values.some((value) => value.trim())) continue;
    if (!values.every((value) => validAnswer(index, value))) return { action: 'cancel' };
    if (schema.type === 'array') {
      if (
        (typeof schema.minItems === 'number' && values.length < schema.minItems) ||
        (typeof schema.maxItems === 'number' && values.length > schema.maxItems)
      )
        return { action: 'cancel' };
      content[key] = values;
    } else {
      if (values.length !== 1 || answered.has(key)) return { action: 'cancel' };
      const value = values[0];
      if (schema.type === 'number' || schema.type === 'integer') content[key] = Number(value);
      else if (schema.type === 'boolean') content[key] = value === 'true';
      else content[key] = value;
    }
    answered.add(key);
  }
  for (const key of required)
    if (typeof key !== 'string' || !answered.has(key)) return { action: 'cancel' };
  return { action: 'accept', content };
}

async function confirmElicitation(
  question: string,
  interactions: ProviderInteractions,
  signal?: AbortSignal,
) {
  const options = [{ label: 'Continue' }, { label: 'Decline' }];
  const result = await interactions.requestQuestion(
    [{ index: 0, question, options }],
    (_, answer) => {
      if (!options.some(({ label }) => label === answer))
        throw new Error('Choose Continue or Decline.');
    },
    signal,
  );
  if (result.cancelled || !interactions.isActive()) return { action: 'cancel' as const };
  const answer = result.answers.at(0);
  const choice = answer?.selected.at(0) ?? answer?.custom;
  return choice === 'Continue' ? { action: 'accept' as const } : { action: 'decline' as const };
}

function schemaOptions(schema: Field): { label: string; description?: string }[] {
  const direct = variantOptions(schema, 'oneOf');
  if (direct) return direct;
  const items = schema.type === 'array' && objectValue(schema.items);
  return items ? (variantOptions(items, 'anyOf') ?? []) : [];
}

// A titled union (oneOf/anyOf) wins over plain enum strings; absent both, the
// caller falls through to the next schema shape.
function variantOptions(
  record: Record<string, unknown>,
  unionKey: 'oneOf' | 'anyOf',
): { label: string; description?: string }[] | undefined {
  const union = record[unionKey];
  if (Array.isArray(union)) return titledOptions(union);
  const values = Array.isArray(record.enum) ? record.enum : [];
  return values.length > 0 ? stringOptions(values) : undefined;
}

function titledOptions(options: unknown[]): { label: string; description?: string }[] {
  return options.flatMap((value) => {
    const option = objectValue(value);
    if (typeof option?.const !== 'string') return [];
    const fallback =
      typeof option.title === 'string' && option.title !== option.const ? option.title : undefined;
    const description = typeof option.description === 'string' ? option.description : fallback;
    return [{ label: option.const, ...(description ? { description } : {}) }];
  });
}

function stringOptions(values: unknown[]): { label: string }[] {
  return values
    .filter((value): value is string => typeof value === 'string')
    .map((label) => ({ label }));
}
