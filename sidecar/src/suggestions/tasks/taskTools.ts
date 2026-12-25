import { z } from 'zod';
import { sessionTool } from '../../mcpToolUtils.js';

const title = z.string().trim().min(1).max(80);

const suggestInput = z.object({
  title: title.describe(
    'Names the work, verb first: "Load the sidecar from the integrity-checked archive".',
  ),
  prompt: z
    .string()
    .trim()
    .min(1)
    .max(8_192)
    .describe(
      [
        'The whole brief, ready to send to an agent that has seen nothing of this chat. In this order:',
        'Background: what this chat did and why, its branch or PR, and what was rejected and why.',
        'Task: one sentence, then how it works today, naming the files, functions and settings involved, and why that is a problem.',
        'Goal: what is true once it is done.',
        'Steps: in order, starting with whatever is still uncertain.',
        'Verify: the commands to run and what to see in the running app.',
        'Limits: what the user asked for on scope, tests, models and pull requests.',
        'Name only what you have seen, and say what you assume. No secrets.',
      ].join('\n'),
    ),
});

export type WrittenBrief = z.infer<typeof suggestInput>;

export interface TaskSuggester {
  suggest(appSessionId: string, brief: WrittenBrief): object;
  withdraw(appSessionId: string, title: string): object;
}

export function taskTools(appSessionId: () => string, tasks: TaskSuggester) {
  return [
    sessionTool(
      'task_suggest',
      'Leave the user a task to start later, with a full brief. Call it before your final reply whenever the turn leaves real work undone: something the user put off, a bug you saw but left alone, the fix your review recommends. Naming that work in the reply is not enough, because it starts in a new chat that knows nothing of this one. It changes no files and starts nothing by itself. The same title again replaces the brief.',
      suggestInput,
      {
        caller: appSessionId,
        run: (caller, brief) => Promise.resolve(tasks.suggest(caller, brief)),
      },
    ),
    sessionTool(
      'task_withdraw',
      'Take back a suggested task that is finished or no longer needed.',
      z.object({ title }),
      {
        caller: appSessionId,
        run: (caller, input) => Promise.resolve(tasks.withdraw(caller, input.title)),
      },
    ),
  ];
}
