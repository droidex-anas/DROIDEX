import type { DroidTool } from '@factory/droid-sdk/node';
import { z } from 'zod';

import { WAKE_TOO_LATE } from './ProjectService.js';

// Unlike Zod's max (UTF-16 units), a Unicode pattern counts JSON Schema characters.
export const bounded = (max: number) =>
  z
    .string()
    .regex(
      new RegExp(`^[\\s\\S]{0,${String(max)}}$`, 'u'),
      `the limit is ${max.toLocaleString('en-US')}.`,
    );
export const text = (max: number) =>
  bounded(max)
    .min(1)
    .refine((value) => /\S/.test(value), 'Give non-blank text.');

export const tooSoon = 'Pick a time at least 5 minutes from now.';

function projectToolFailure(error: z.ZodError, input: unknown, name: string): string {
  const issue = error.issues[0];
  const field = issue.path.join('.') || 'input';
  if (issue.code === 'unrecognized_keys') return `${issue.keys[0]}: omit this field.`;
  if (issue.path[0] === 'in_minutes') {
    if (issue.code === 'too_small') return tooSoon;
    if (issue.code === 'too_big') return WAKE_TOO_LATE;
  }
  if (
    issue.code === 'invalid_string' &&
    issue.validation === 'regex' &&
    issue.message.startsWith('the limit is ')
  ) {
    let value = input;
    for (const key of issue.path) {
      if (!value || typeof value !== 'object') break;
      value = Object.getOwnPropertyDescriptor(value, key)?.value;
    }
    if (typeof value === 'string') {
      const size = Array.from(value).length.toLocaleString('en-US');
      if (name === 'report')
        return `${field} is ${size} characters; keep it under ${issue.message.slice('the limit is '.length)}`;
      return `${field}: ${size} characters; ${issue.message}`;
    }
  }
  return `${field}: ${issue.message}`;
}

export function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

export function projectTool<Name extends string, Context>(current: () => Context) {
  let pending = Promise.resolve();
  return function define<S extends z.ZodRawShape>(
    name: Name,
    description: string,
    schema: z.ZodObject<S>,
    run: (input: z.infer<z.ZodObject<S>>, context: Context) => Promise<object>,
  ): DroidTool & { name: Name } {
    // SDK tool() parses and strips fields before the handler can return a refusal.
    return {
      name,
      description,
      inputSchema: schema.shape,
      handler(raw) {
        const call = pending.then(async () => {
          try {
            const context = current();
            const input = schema.strict().parse(raw);
            const result = await run(input, context);
            return { content: [{ type: 'text' as const, text: JSON.stringify(result) }] };
          } catch (error) {
            const message =
              error instanceof z.ZodError
                ? projectToolFailure(error, raw, name)
                : errorMessage(error);
            return { isError: true, content: [{ type: 'text' as const, text: message }] };
          }
        });
        pending = call.then(() => undefined);
        return call;
      },
    };
  };
}

export function minutesAgo(at: number) {
  const minutes = Math.floor((Date.now() - at) / 60_000);
  return minutes < 1 ? 'just now' : `${String(minutes)} minute${minutes === 1 ? '' : 's'} ago`;
}

export function cut(content: string, limit: number) {
  const characters = Array.from(content);
  if (characters.length <= limit) return content;
  const ending = '\n[Content cut to fit the limit.]';
  return characters.slice(0, Math.max(0, limit - ending.length)).join('') + ending;
}

export function localTime(at: number) {
  const date = new Date(at);
  const today = date.toDateString() === new Date().toDateString();
  return date.toLocaleString('en-US', {
    ...(!today && { month: 'short', day: 'numeric' }),
    hour: 'numeric',
    minute: '2-digit',
  });
}
