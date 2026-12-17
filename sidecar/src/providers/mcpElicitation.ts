import { isIPv6 } from 'node:net';
import { runInNewContext } from 'node:vm';
import type { SessionQuestion } from '@droidex/protocol';
import { z } from 'zod';
import { objectValue } from '../values.js';
import type { ProviderInteractions } from './interactions.js';

type Field = Record<string, unknown>;
type Content = Record<string, string | number | boolean | string[]>;

const email = z.string().email();
const date = z.string().date();
const dateTime = z.string().datetime({ offset: true });

function isRfc3986Uri(value: string): boolean {
  // Validate escapes before treating '%' as a component character. URL parsers
  // normalize invalid input and impose scheme-specific rules on the authority.
  if (/[^\x21-\x7e]|%(?![\da-f]{2})/i.test(value)) return false;
  const parts = /^[a-z][a-z\d+.-]*:(?:\/\/([^/?#]*))?([^?#]*)(?:\?([^#]*))?(?:#(.*))?$/i.exec(
    value,
  );
  if (!parts) return false;
  const [, authority, path, query = '', fragment = ''] = parts;
  const pathChars = /^[a-z\d._~!$&'()*+,;=:%@/-]*$/i;
  const queryChars = /^[a-z\d._~!$&'()*+,;=:%@/?-]*$/i;
  if (!pathChars.test(path) || !queryChars.test(query) || !queryChars.test(fragment)) return false;
  if (!authority) return true;

  const hostPort =
    /^(?:[a-z\d._~!$&'()*+,;=:%-]*@)?(\[[^\]]*\]|[a-z\d._~!$&'()*+,;=%-]*)(?::\d*)?$/i.exec(
      authority,
    );
  if (!hostPort) return false;
  const host = hostPort[1];
  if (!host.startsWith('[')) return true;
  const literal = host.slice(1, -1);
  return (
    (!literal.includes('%') && isIPv6(literal)) ||
    /^v[\da-f]+\.[a-z\d._~!$&'()*+,;=:-]+$/i.test(literal)
  );
}

function validString(schema: Field | undefined, value: string) {
  if (typeof schema?.minLength === 'number' && value.length < schema.minLength) return false;
  if (typeof schema?.maxLength === 'number' && value.length > schema.maxLength) return false;
  if (typeof schema?.pattern === 'string') {
    try {
      if (
        !runInNewContext(
          'new RegExp(pattern, "u").test(value)',
          { pattern: schema.pattern, value },
          { timeout: 50 },
        )
      )
        return false;
    } catch {
      return false;
    }
  }
  switch (schema?.format) {
    case 'email':
      return email.safeParse(value).success;
    case 'uri':
      return isRfc3986Uri(value);
    case 'date':
      return date.safeParse(value).success;
    case 'date-time':
      return dateTime.safeParse(value).success && Number.isFinite(Date.parse(value));
    default:
      return true;
  }
}

function typedSelections(text: string, exactChoice: boolean): string[] {
  if (exactChoice) return [text];
  if (text.trimStart().startsWith('[')) {
    try {
      const items: unknown = JSON.parse(text.trim());
      if (Array.isArray(items) && items.length && items.every((item) => typeof item === 'string'))
        return items;
    } catch {
      // An ordinary choice label can also start with a bracket.
    }
  }
  return text
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
}

export async function mcpElicitation(
  params: unknown,
  interactions: ProviderInteractions,
  signal?: AbortSignal,
): Promise<{ action: 'accept' | 'decline' | 'cancel'; content?: Content }> {
  const request = objectValue(params);
  if (signal?.aborted || !interactions.isActive() || typeof request?.message !== 'string')
    return { action: 'cancel' };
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
    if (options.length) {
      if (!isChoice(index, value)) return false;
    } else if (!value.trim()) return false;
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
    if (schema.type === 'array') return validString(objectValue(schema.items), value);
    return schema.type === 'string' && validString(schema, value);
  }
  function parseAnswer(index: number, selected: string[], custom?: string) {
    const { schema, customField } = fields[index];
    const values = [...selected];
    let companion: string | undefined;
    if (
      custom !== undefined &&
      (custom.trim() || isChoice(index, custom)) &&
      !values.includes(custom)
    ) {
      const typed =
        schema.type === 'array' ? typedSelections(custom, isChoice(index, custom)) : [custom];
      if (customField && typed.length === 1 && !isChoice(index, typed[0])) {
        if (!validString(customField.schema, custom)) return 'a valid custom value';
        companion = custom;
      } else {
        if (!typed.length) return 'at least one selection';
        for (const item of typed) if (!values.includes(item)) values.push(item);
      }
    }
    if (!values.every((value) => validAnswer(index, value))) {
      const { options } = questions[index];
      return options.length ? options.map(({ label }) => label).join(', ') : String(schema.type);
    }
    if (schema.type === 'array' && (values.length || companion)) {
      if (typeof schema.minItems === 'number' && values.length < schema.minItems)
        return `at least ${String(schema.minItems)} selections`;
      if (typeof schema.maxItems === 'number' && values.length > schema.maxItems)
        return `at most ${String(schema.maxItems)} selections`;
    }
    return { values, companion };
  }
  const result = await interactions.requestQuestion(
    questions,
    (index, answer) => {
      const { question } = questions[index];
      const parsed = parseAnswer(index, [], answer);
      if (
        typeof parsed === 'string' ||
        (required.has(fields[index].key) && !parsed.values.length && !parsed.companion)
      ) {
        const expected = typeof parsed === 'string' ? parsed : 'a non-empty answer';
        throw new Error(`Invalid answer "${answer}" for "${question}". Expected ${expected}.`);
      }
    },
    signal,
  );
  if (signal?.aborted || result.cancelled || !interactions.isActive()) return { action: 'cancel' };
  const content: Content = {};
  const answered = new Set<string>();
  for (const { index, selected, custom } of result.answers) {
    const field = fields.at(index);
    if (!field || index < 0 || !Number.isInteger(index) || answered.has(field.key))
      return { action: 'cancel' };
    const { key, schema, customField } = field;
    const parsed = parseAnswer(index, selected, custom);
    if (typeof parsed === 'string') return { action: 'cancel' };
    const { values, companion } = parsed;
    if (customField && companion) {
      content[customField.key] = companion;
      answered.add(key);
    }
    if (!values.length) continue;
    if (schema.type === 'array') {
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
  if (signal?.aborted || result.cancelled || !interactions.isActive())
    return { action: 'cancel' as const };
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
