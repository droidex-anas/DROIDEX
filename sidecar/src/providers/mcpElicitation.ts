import type { SessionQuestion } from '@droidex/protocol';
import { objectValue } from '../values.js';
import type { ProviderInteractions } from './interactions.js';

type Field = Record<string, unknown>;
type Content = Record<string, string | number | boolean | string[]>;

export async function mcpElicitation(
  params: unknown,
  interactions: ProviderInteractions,
): Promise<{ action: 'accept' | 'decline' | 'cancel'; content?: Content }> {
  const request = objectValue(params);
  if (!interactions.isActive() || typeof request?.message !== 'string') return { action: 'cancel' };
  if (request.mode === 'url') {
    if (typeof request.url !== 'string' || !request.url) return { action: 'cancel' };
    return confirmElicitation(`${request.message}\n${request.url}\nContinue?`, interactions);
  }
  if (request.mode !== 'form' && request.mode !== 'openai/form' && request.mode !== 'openaiForm')
    return { action: 'cancel' };
  const requested = objectValue(request.requestedSchema);
  const properties = objectValue(requested?.properties);
  if (!properties) return { action: 'cancel' };
  const required = new Set(Array.isArray(requested?.required) ? requested.required : []);
  const entries = Object.entries(properties);
  if (!entries.length) {
    const result = await confirmElicitation(request.message, interactions);
    return result.action === 'accept' ? { action: 'accept', content: {} } : result;
  }
  const fields: { key: string; schema: Field; customKey?: string }[] = [];
  const questions: SessionQuestion['questions'] = [];
  for (let i = 0; i < entries.length; i++) {
    const [key, value] = entries[i];
    const schema = objectValue(value);
    if (!schema || typeof schema.type !== 'string') return { action: 'cancel' };
    const options = schemaOptions(schema);
    const next = entries.at(i + 1);
    const companion = objectValue(next?.[1]);
    let customKey: string | undefined;
    if (
      options.length &&
      next?.[0] === `${key}_custom` &&
      !required.has(next[0]) &&
      companion?.type === 'string' &&
      !schemaOptions(companion).length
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
      const expected = options.length
        ? options.map(({ label }) => label).join(', ')
        : String(schema.type);
      throw new Error(`Invalid answer "${answer}" for "${question}". Expected ${expected}.`);
    }
  });
  if (result.cancelled || !interactions.isActive()) return { action: 'cancel' };
  const content: Content = {};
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
      if (schema.type === 'number' || schema.type === 'integer') content[key] = Number(value);
      else if (schema.type === 'boolean') content[key] = value === 'true';
      else content[key] = value;
    }
  }
  return { action: 'accept', content };
}

async function confirmElicitation(question: string, interactions: ProviderInteractions) {
  const options = [{ label: 'Continue' }, { label: 'Decline' }];
  const result = await interactions.requestQuestion(
    [{ index: 0, question, options }],
    (_, answer) => {
      if (!options.some(({ label }) => label === answer))
        throw new Error('Choose Continue or Decline.');
    },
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
