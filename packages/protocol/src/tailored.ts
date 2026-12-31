import type { z } from 'zod/v3';
import { TEAMMATE_INSTRUCTIONS_LIMIT } from './teammates.js';
import type { tailoredHabitSchema, tailoredQuestionSchema } from './wire/tailored.js';

export type TailoredHabit = z.infer<typeof tailoredHabitSchema>;
export type TailoredQuestion = z.infer<typeof tailoredQuestionSchema>;

export function tailoredInstructions(
  base: string,
  habits: readonly string[],
  adds: readonly string[],
): string {
  const cleanBase = base.trim();
  const lines = [...new Set([...habits, ...adds].map((line) => line.trim()).filter(Boolean))];
  if (lines.length === 0) return cleanBase.slice(0, TEAMMATE_INSTRUCTIONS_LIMIT);
  const list = lines.map((line) => `- ${line}`).join('\n');
  const combined = cleanBase ? `${cleanBase}\n\n${list}` : list;
  return combined.slice(0, TEAMMATE_INSTRUCTIONS_LIMIT);
}
