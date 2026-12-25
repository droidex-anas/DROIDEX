import { useEffect } from 'react';
import type { BotActivityDetail, BotActivityRow, BotSnapshot } from '@droidex/protocol';
import { bot, useBot } from '../../../features/bot/bot';
import { accountName, shareReached } from '../accounts';
import { modelNameOf } from '../botView';
import type { BotChild } from '../kit/contract';
import { COMMITMENT_STATUS, type BotStatus } from '../kit/status';
import { LIVE } from '../kit/WorkCards';
import { attempt } from './act';

type Child = BotActivityDetail['children'][number];

export const isOver = ({ status }: BotActivityRow) =>
  status === 'verified' || status === 'failed' || status === 'cancelled';

/** Everything about a job, kept current for as long as something shows it. */
export function useJobDetail(id: string, wanted = true): BotActivityDetail | undefined {
  useEffect(() => {
    if (!wanted) return;
    const release = bot.trackActivityDetail(id);
    // Its failure shows as the job without its details, which the row still names.
    bot.readActivity(id).catch(() => undefined);
    return release;
  }, [id, wanted]);
  return useBot((state) => (wanted ? state.activityDetails[id] : undefined));
}

/** Where a job stands. One nobody is on goes nowhere while the bot may not go on by itself. */
export function standingOf(
  job: BotActivityRow,
  detail: BotActivityDetail | undefined,
  snapshot: BotSnapshot,
): BotStatus {
  const { home } = snapshot;
  const idle = detail && !detail.children.some(({ state }) => LIVE.has(state));
  return job.status === 'running' && idle && !home.busy && shareReached(snapshot)
    ? 'waiting'
    : COMMITMENT_STATUS[job.status];
}

/** An agent on a job, by its own part of it, or by who it is when it has all of it. */
export function agentOf(
  child: Child,
  job: BotActivityRow | undefined,
  snapshot: BotSnapshot,
): BotChild {
  const { chat, role, login, modelId, reasoningEffort, state, title } = child;
  return {
    chat,
    role,
    provider: login.provider,
    modelName: modelNameOf(snapshot, login, modelId),
    reasoningEffort,
    state,
    title: title === job?.title ? accountName(snapshot.customize, login) : title,
  };
}

/** Stops one agent, for as long as Bot offers it. */
export function stopOf(job: BotActivityRow, child: Child): (() => void) | undefined {
  const stop = job.actions.find(
    (action) => action.command === 'bot.chat.stop' && action.chat === child.chat,
  );
  if (stop?.command !== 'bot.chat.stop') return undefined;
  const { chat, epoch } = stop;
  return () => {
    void attempt(bot.stopChat({ chat, epoch }));
  };
}

export function pullRequestNumber(url: string): string {
  return `#${url.split('/').at(-1) ?? ''}`;
}
