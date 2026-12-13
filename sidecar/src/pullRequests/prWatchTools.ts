import { githubPrUrl } from '@droidex/protocol';
import { z } from 'zod';
import { sessionTool } from '../mcpToolUtils.js';
import type { SessionCaller } from '../sidebar/sessionCaller.js';
import type { SidebarSessions } from '../sidebar/SidebarSessions.js';
import type { PrAutoFixService } from './PrAutoFixService.js';

export function prWatchTools(
  caller: () => SessionCaller,
  sidebar: Pick<SidebarSessions, 'watchTarget'>,
  service: PrAutoFixService,
) {
  const sessionId = z.string().min(1).optional();
  const target = async (id?: string) => {
    const from = caller();
    if (typeof from === 'string') {
      if (id && id !== from)
        throw new Error("Auto-fix PR tools can only control this chat's own watch.");
      return from;
    }
    if (!id) throw new Error('Specify the DROIDEX sessionId.');
    await sidebar.watchTarget(from, id);
    return id;
  };
  return [
    sessionTool(
      'pr_watch_set',
      'Enable or disable Auto-fix PR in this chat or a chat you started outside DROIDEX. Omit pr for the current branch, or supply a GitHub PR URL or number. Resume a paused watch with reset_cap.',
      z.object({
        sessionId,
        enabled: z.boolean(),
        pr: z.union([z.string().regex(githubPrUrl), z.number().int().positive().safe()]).optional(),
        max_wakes: z.number().int().min(1).max(10).optional(),
        reset_cap: z.boolean().optional(),
      }),
      async (input) => {
        const appSessionId = await target(input.sessionId);
        return {
          watch: await service.set({
            type: 'pr_autofix.set',
            appSessionId,
            enabled: input.enabled,
            prUrl: typeof input.pr === 'string' ? input.pr : undefined,
            prNumber: typeof input.pr === 'number' ? input.pr : undefined,
            maxWakes: input.max_wakes,
            resetCap: input.reset_cap,
          }),
        };
      },
    ),
    sessionTool(
      'pr_watch_status',
      'Inspect Auto-fix PR, checks, unresolved threads and remaining wakes. Check now polls an enabled watch.',
      z.object({ sessionId, check_now: z.boolean().optional() }),
      async (input) => {
        const id = await target(input.sessionId);
        const watch = input.check_now ? await service.check(id) : service.status(id);
        return { watch, wakesRemaining: watch ? Math.max(0, watch.maxWakes - watch.wakesUsed) : 0 };
      },
    ),
  ];
}
