import { PROVIDER_KINDS } from '@droidex/protocol';
import { z } from 'zod';
import { reasoningSchema, sessionTool } from '../mcpToolUtils.js';
import type { OutsideCaller } from './sessionCaller.js';
import type { SpawnedChats } from './spawnedChats.js';

const startInput = z.object({
  title: z
    .string()
    .min(1)
    .max(120)
    .trim()
    .min(1)
    .describe("What the chat is for, without a teammate's name."),
  prompt: z
    .string()
    .min(1)
    .max(8_192)
    .regex(/\S/)
    .describe('The whole task, including its context.'),
  teammate: z
    .string()
    .trim()
    .min(1)
    .max(40)
    .optional()
    .describe(
      "A saved teammate's name from session_list. It runs on its own model and autonomy, and the user sees its answer here directly. Give model or harness when the user named one for this task; on Auto it starts at medium and you can ask for less on small work or up to high when it pays off (a deep review, a hard bug). To ask or tell it something, or to go on with a chat you started, use session_send.",
    ),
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
  ultracode: z
    .boolean()
    .optional()
    .describe(
      "Claude Code only: Ultracode on top of the effort, which uses limits faster. Pass true only when the user asked for it. Inherits this chat's on the same harness unless you set effort.",
    ),
  folder: z
    .string()
    .min(1)
    .max(1_000)
    .optional()
    .describe(
      "An absolute directory path, including any path in session_list's workspaceFolders. Omit to inherit this chat's folder or start without a workspace if this chat has none.",
    ),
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

// The same input, described for an agent outside DROIDEX. harness and folder
// stay optional here so that leaving one out gets its own refusal.
const outsideStartInput = startInput.omit({ teammate: true }).extend({
  harness: startInput.shape.harness.describe('Required: the harness the chat runs on.'),
  folder: startInput.shape.folder.describe(
    'Required: absolute path of the folder the chat works in.',
  ),
  report_back: startInput.shape.report_back.describe(
    'Not for agents outside DROIDEX: use session_read with wait_seconds.',
  ),
});

export function sessionStartTool(appSessionId: () => string, chats: SpawnedChats) {
  return sessionTool(
    'session_start',
    "Start a separate sidebar chat for a decided task at this chat's autonomy, or a saved teammate at its own. With teammate it is for a piece of work that needs its own folder or runs beside others; to ask or tell a teammate something, use session_send with its name. For a task that needs a workspace, use this chat's folder or choose an absolute path from session_list's workspaceFolders. Ask it to report_back or use session_read. Pending reports survive a restart.",
    startInput,
    (input) => chats.start(appSessionId(), input),
  );
}

export function outsideSessionStartTool(caller: OutsideCaller, chats: SpawnedChats) {
  return sessionTool(
    'session_start',
    'Start a chat in the DROIDEX sidebar for a decided task, at the autonomy the user allows you. Use session_read with wait_seconds to hear back.',
    outsideStartInput,
    (input) => chats.start(caller, input),
  );
}
