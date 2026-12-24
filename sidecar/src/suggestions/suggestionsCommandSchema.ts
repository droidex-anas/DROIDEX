import { z } from 'zod';
import { settingsSchema } from './suggestionSettings.js';

const appSessionId = z.string().min(1).max(256);
const folder = z.string().min(1).max(4_096);
const key = z.string().min(1).max(64);

export const suggestionsCommandSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('suggestions.configure'),
    change: settingsSchema.partial().strict(),
  }),
  z.object({ type: z.literal('suggestions.drafting'), appSessionId, drafting: z.boolean() }),
  z.object({ type: z.literal('suggestions.dismissPrediction'), appSessionId }),
  z.object({ type: z.literal('suggestions.showTasks'), cwd: folder.nullable() }),
  z.object({
    type: z.literal('suggestions.hideTask'),
    cwd: folder,
    key,
    choice: z.enum(['snoozed', 'done', 'dismissed']),
  }),
  z.object({ type: z.literal('suggestions.restoreTask'), workspace: folder, key }),
  z.object({ type: z.literal('suggestions.listHidden') }),
  z.object({ type: z.literal('suggestions.clear') }),
]);
