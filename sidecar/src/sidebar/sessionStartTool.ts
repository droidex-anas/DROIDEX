import { PROVIDER_KINDS } from '@droidex/protocol';
import { z } from 'zod';
import { reasoningSchema, sessionTool } from '../mcpToolUtils.js';
import type { SpawnedChats } from './spawnedChats.js';

const startInput = z.object({
  title: z.string().min(1).max(120).trim().min(1),
  prompt: z
    .string()
    .min(1)
    .max(8_192)
    .regex(/\S/)
    .describe('The whole task, including its context.'),
  harness: z.enum(PROVIDER_KINDS).optional().describe("Default: this chat's harness."),
  profile: z
    .string()
    .min(1)
    .max(80)
    .optional()
    .describe('Droid only: main or an enabled Alt login from check_limits.'),
  model: z
    .string()
    .min(1)
    .max(200)
    .optional()
    .describe("Model id or display name. Inherits this chat's model on the same harness."),
  effort: reasoningSchema.optional(),
  folder: z
    .string()
    .min(1)
    .max(1_000)
    .optional()
    .describe("Absolute folder path. Default: this chat's folder."),
  worktree: z
    .string()
    .max(80)
    .trim()
    .min(1)
    .optional()
    .describe('Create a branch with this name from HEAD and work in its own checkout.'),
  report_back: z
    .boolean()
    .optional()
    .describe('Send completed replies and failures back here. Default: false.'),
});

export type ChatStartInput = z.infer<typeof startInput>;

export function sessionStartTool(appSessionId: () => string, chats: SpawnedChats) {
  return sessionTool(
    'session_start',
    "Start a separate sidebar chat for a decided task at this chat's autonomy. Ask it to report_back or use session_read. Pending reports may be lost on restart; use session_read to catch up.",
    startInput,
    (input) => chats.start(appSessionId(), input),
  );
}
