import { githubPrUrl } from '@droidex/protocol';
import { z } from 'zod';
import { sessionTool } from '../mcpToolUtils.js';
import type { SessionCaller } from '../sidebar/sessionCaller.js';
import type { SidebarSessions } from '../sidebar/SidebarSessions.js';
import type { PrAutoFixService } from './PrAutoFixService.js';

export type PrWatchPort = Pick<PrAutoFixService, 'set' | 'check' | 'status'>;

export function prWatchTools(
  caller: () => SessionCaller,
  sidebar: Pick<SidebarSessions, 'watchTarget'> | undefined,
  service: PrWatchPort | undefined,
  assertCurrent?: () => void,
) {
  const sessionId = z.string().min(1).optional();
  const resolveTarget = (from: SessionCaller, id?: string) => {
    if (!service) throw new Error('Auto-fix PR is unavailable.');
    if (typeof from === 'string') {
      if (id && id !== from)
        throw new Error("Auto-fix PR tools can only control this chat's own watch.");
      return { appSessionId: from, service };
    }
    if (!sidebar) throw new Error('Auto-fix PR is unavailable.');
    if (!id) throw new Error('Specify the DROIDEX sessionId.');
    return { appSessionId: id, service, authorization: sidebar.watchTarget(from, id) };
  };
  const scope = sidebar ? 'in this chat or a chat you started outside DROIDEX' : 'for this session';
  return [
    sessionTool(
      'pr_watch_set',
      `Enable or disable Auto-fix PR ${scope}. Omit pr for the current branch, or supply a GitHub PR URL or number. Resume a paused watch with reset_cap. While it is on, DROIDEX wakes you when checks fail or reviewers comment; do not start your own CI watch.`,
      z.object({
        sessionId,
        enabled: z.boolean(),
        // Refine the union as a whole so Codex gets a flat schema instead of anyOf.
        pr: z
          .union([z.string(), z.number()])
          .refine(
            (pr) =>
              typeof pr === 'string' ? githubPrUrl.test(pr) : Number.isSafeInteger(pr) && pr > 0,
            'Expected a GitHub PR URL or positive PR number.',
          )
          .optional(),
        max_wakes: z.number().int().min(1).max(10).optional(),
        reset_cap: z.boolean().optional(),
      }),
      {
        caller,
        async run(from, input) {
          const { appSessionId, service, authorization } = resolveTarget(from, input.sessionId);
          if (authorization) await authorization;
          return {
            watch: await service.set(
              {
                type: 'pr_autofix.set',
                appSessionId,
                enabled: input.enabled,
                prUrl: typeof input.pr === 'string' ? input.pr : undefined,
                prNumber: typeof input.pr === 'number' ? input.pr : undefined,
                maxWakes: input.max_wakes,
                resetCap: input.reset_cap,
              },
              from,
              assertCurrent,
            ),
          };
        },
      },
    ),
    sessionTool(
      'pr_watch_status',
      'Inspect Auto-fix PR, checks, unresolved threads and remaining wakes. Check now polls an enabled watch.',
      z.object({ sessionId, check_now: z.boolean().optional() }),
      {
        caller,
        async run(from, input) {
          const { appSessionId: id, service, authorization } = resolveTarget(from, input.sessionId);
          if (authorization) await authorization;
          const watch = input.check_now ? await service.check(id) : service.status(id);
          return {
            watch,
            wakesRemaining: watch ? Math.max(0, watch.maxWakes - watch.wakesUsed) : 0,
          };
        },
      },
    ),
  ];
}
