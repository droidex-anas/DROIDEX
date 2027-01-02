import { z } from 'zod/v3';
import { appSessionIdSchema } from './primitives.js';

export const tailoredHabitSchema = z
  .object({
    text: z.string().trim().min(1).max(300),
    chats: z.array(appSessionIdSchema).max(40),
  })
  .strict();

export const tailoredOptionSchema = z
  .object({
    label: z.string().trim().min(1).max(120),
    adds: z
      .string()
      .trim()
      .max(500)
      .optional()
      .describe('Instruction line added when this option is picked.'),
    onPullRequest: z
      .literal(true)
      .optional()
      .describe('also starts it by itself on each pull request a chat opens'),
  })
  .strict()
  .refine(
    ({ adds, onPullRequest }) => adds !== undefined || onPullRequest === true,
    'Question option needs adds or onPullRequest.',
  );

export const tailoredQuestionSchema = z
  .object({
    question: z.string().trim().min(1).max(300),
    options: z.array(tailoredOptionSchema).min(2).max(4),
    suggested: z.string().trim().min(1).max(120),
  })
  .strict()
  .refine(
    ({ options }) => new Set(options.map(({ label }) => label)).size === options.length,
    'Question options must have distinct labels.',
  )
  .refine(
    ({ options, suggested }) => options.some(({ label }) => label === suggested),
    'Suggested answer must match one of the options.',
  );

export const tailoredHabitsSchema = z.array(tailoredHabitSchema).max(6);
export const tailoredQuestionsSchema = z.array(tailoredQuestionSchema).max(2);
