import { tool } from '@factory/droid-sdk/node';
import { z } from 'zod';
import { DROID_PROFILES, PROVIDER_KINDS } from '@droidex/protocol';
import { enabledDroidProfiles } from '../droidProfiles.js';
import { autonomySchema, jsonResult, reasoningSchema, safeTool } from '../mcpToolUtils.js';

import type { ChatStartInput } from './chatSettings.js';
import type { SpawnedChats } from './spawnedChats.js';

const startInput = z.object({
  title: z.string().trim().min(1).max(120).describe("Short task name in the user's words."),
  prompt: z
    .string()
    .trim()
    .min(1)
    .max(8_192)
    .describe('The whole task, with everything it needs to start.'),
  provider: z.enum(PROVIDER_KINDS).optional().describe("Harness. Omit for this chat's."),
  profile: z.enum(['main', ...DROID_PROFILES]).optional(),
  modelId: z
    .string()
    .min(1)
    .max(200)
    .optional()
    .describe(
      "Model id or display name. Omit to inherit this chat's model. Unknown models are refused.",
    ),
  reasoningEffort: reasoningSchema.optional(),
  autonomy: autonomySchema.optional().describe("At most this chat's. Omit to inherit it."),
  workspace: z
    .enum(['inherit', 'worktree'])
    .optional()
    .describe("inherit (default): this chat's folder. worktree: its own checkout on a new branch."),
  branch: z
    .string()
    .min(1)
    .max(80)
    .optional()
    .describe('Worktree branch. Named after the task when omitted.'),
  base: z
    .string()
    .min(1)
    .max(200)
    .optional()
    .describe('Commit, branch or tag the worktree starts from. HEAD when omitted.'),
});

export function sessionStartTool(appSessionId: () => string, chats: SpawnedChats) {
  const profiles = enabledDroidProfiles();
  // A disabled profile must be rejected, not discarded by MCP validation.
  return tool(
    'session_start',
    'Start a separate DROIDEX chat for a decided task; include all task context in prompt. It appears in the sidebar, talks to the user there, and does not report back: read it with session_read and message it with session_send. Settings inherit from this chat unless specified.',
    {
      ...startInput.shape,
      profile: profiles.length
        ? z
            .enum(['main', ...profiles])
            .optional()
            .describe(
              `Local Factory login for a Droid chat. Omit to inherit. ${profiles.join(', ')}: the user's isolated extra subscriptions, each with its own quota. Use the one the user names, or check factory_usage and pick one with room to spread work across subscriptions.`,
            )
        : z.literal('main').optional().describe('Droid login profile. Omit for the current login.'),
      modelId: profiles.length
        ? startInput.shape.modelId.describe(
            'Model id or display name for Main. An extra profile requires an exact model id available to its own Factory account; omit to inherit this chat model id.',
          )
        : startInput.shape.modelId,
    },
    safeTool(async (input: ChatStartInput) => {
      const chat = await chats.start(appSessionId(), input);
      return jsonResult({
        ok: true,
        sessionId: chat.appSessionId,
        title: chat.title,
        ...(chat.droidProfile ? { droidProfile: chat.droidProfile } : {}),
        ...(chat.cwd ? { cwd: chat.cwd } : {}),
        ...(chat.branch ? { branch: chat.branch } : {}),
        note: 'Started a sidebar chat. It will not report here; read it with session_read.',
      });
    }),
  );
}
