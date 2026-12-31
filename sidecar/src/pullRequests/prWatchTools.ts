import { githubPrUrl, PR_WATCH_MODES, type PrWatch } from '@droidex/protocol';
import { z } from 'zod';
import { sessionTool } from '../mcpToolUtils.js';
import type { SessionCaller } from '../sidebar/sessionCaller.js';
import type { SidebarSessions } from '../sidebar/SidebarSessions.js';
import type { PrWatchService } from './PrWatchService.js';

export type PrWatchPort = Pick<PrWatchService, 'set' | 'check' | 'status' | 'autoFixes'>;

const SET = `Watch a GitHub pull request for this chat. Modes: "notify" keeps its live card in the chat and never wakes you; "fix" (Auto-fix) also wakes you, once checks and reviewers are done, with failing or stuck checks, review comments, conflicts and passing checks; "once" wakes you only when the checks of its latest commit finish or it becomes ready to merge; "off" stops watching. Use "fix" only when the user asked you to keep fixing or handling the PR, "once" when they asked to hear when CI finishes or to merge it then, and "notify" when they say to stop fixing it. The watch outlives your turn, so never start a CI watch, a polling loop, a scheduled check or another PR watcher of your own.`;

export function prWatchTools(
  caller: () => SessionCaller,
  sidebar: Pick<SidebarSessions, 'watchTarget'> | undefined,
  service: PrWatchPort | undefined,
  assertCurrent?: () => void,
) {
  const sessionId = z.string().min(1).optional();
  const resolveTarget = (from: SessionCaller, id?: string) => {
    if (!service) throw new Error('Watching pull requests is unavailable.');
    if (typeof from === 'string') {
      if (id && id !== from) throw new Error("PR watch tools only control this chat's own PRs.");
      return { appSessionId: from, service };
    }
    if (!sidebar) throw new Error('Watching pull requests is unavailable.');
    if (!id) throw new Error('Specify the DROIDEX sessionId.');
    return { appSessionId: id, service, authorization: sidebar.watchTarget(from, id) };
  };
  return [
    sessionTool(
      'pr_watch_set',
      `${SET} Omit pr for the current branch's PR; "off" and "notify" without pr reach every PR the chat follows. A paused Auto-fix resumes with reset_cap.${sidebar ? ' Works on this chat or one you started outside DROIDEX.' : ''}`,
      z.object({
        sessionId,
        mode: z.enum(PR_WATCH_MODES),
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
          const watches = await service.set(
            {
              appSessionId,
              mode: input.mode,
              prUrl: typeof input.pr === 'string' ? input.pr : undefined,
              prNumber: typeof input.pr === 'number' ? input.pr : undefined,
              maxWakes: input.max_wakes,
              resetCap: input.reset_cap,
            },
            from,
            assertCurrent,
          );
          return { watches: watches.map((watch) => report(watch, appSessionId)) };
        },
      },
    ),
    sessionTool(
      'pr_watch_status',
      'The pull requests this chat watches: checks, unresolved comments, and whether Auto-fix is on. check_now reads GitHub first.',
      z.object({ sessionId, check_now: z.boolean().optional() }),
      {
        caller,
        async run(from, input) {
          const { appSessionId, service, authorization } = resolveTarget(from, input.sessionId);
          if (authorization) await authorization;
          if (input.check_now) await service.check();
          return {
            watches: service.status(appSessionId).map((watch) => report(watch, appSessionId)),
          };
        },
      },
    ),
  ];
}

/** A watch as one chat may see it: whether it is that chat's to fix, and never which others follow. */
function report({ autoFix, ...watch }: PrWatch, appSessionId: string) {
  const pr = {
    prUrl: watch.prUrl,
    prNumber: watch.prNumber,
    title: watch.title,
    prState: watch.prState,
    isDraft: watch.isDraft,
    headRefOid: watch.headRefOid,
    checks: watch.checks,
    unresolvedThreads: watch.unresolvedThreads,
    lastCheckedAt: watch.lastCheckedAt,
    lastError: watch.lastError,
  };
  if (autoFix?.appSessionId !== appSessionId) return { ...pr, mode: 'notify' };
  const { status, once, maxWakes, wakesUsed, pausedReason, error } = autoFix;
  return {
    ...pr,
    mode: once ? 'once' : 'fix',
    status,
    wakesRemaining: maxWakes - wakesUsed,
    pausedReason,
    error,
  };
}
