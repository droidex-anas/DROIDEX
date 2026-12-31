import { ANSWERING_PROVIDERS, TASK_SEARCHES } from '@droidex/protocol';
import { reasoningEffortSchema } from '@droidex/protocol/wire';
import { z } from 'zod';

const appSessionId = z.string().min(1).max(256);
const folder = z.string().min(1).max(4_096);
const key = z.string().min(1).max(64);

export const predictionModelSchema = z
  .object({
    provider: z.enum(ANSWERING_PROVIDERS),
    modelId: z.string().min(1).max(256),
    effort: reasoningEffortSchema.optional(),
  })
  .nullable();

export const taskSearchSchema = z.enum(TASK_SEARCHES);

export const suggestionsCommandSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('suggestions.configure'),
    change: z
      .object({
        predictions: z.boolean(),
        botPredictions: z.boolean(),
        suggestTeammates: z.boolean(),
        predictionModel: predictionModelSchema,
        learnHabits: z.boolean(),
        tasks: z.boolean(),
        taskSearch: taskSearchSchema,
        taskSearchModel: predictionModelSchema,
      })
      .partial()
      .strict(),
  }),
  z.object({ type: z.literal('suggestions.leaveOut'), cwd: folder, leftOut: z.boolean() }),
  z.object({ type: z.literal('suggestions.drafting'), appSessionId, drafting: z.boolean() }),
  z.object({ type: z.literal('suggestions.dismissPrediction'), appSessionId }),
  z.object({ type: z.literal('suggestions.showTasks'), cwd: folder }),
  z.object({ type: z.literal('suggestions.showBotTasks') }),
  z.object({ type: z.literal('suggestions.hideTask'), cwd: folder, key }),
  z.object({ type: z.literal('suggestions.restoreTask'), workspace: folder, key }),
  z.object({ type: z.literal('suggestions.listHidden') }),
  z.object({ type: z.literal('suggestions.listHabits') }),
  z.object({ type: z.literal('suggestions.removeHabit'), habit: z.string().min(1).max(256) }),
  z.object({ type: z.literal('suggestions.clearHabits') }),
  z.object({ type: z.literal('suggestions.clear') }),
]);
