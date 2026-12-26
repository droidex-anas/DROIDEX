import { useEffect } from 'react';
import type { BotActivityDetail, BotActivityRow, BotSnapshot } from '@droidex/protocol';
import { bot, useBot } from '../../../features/bot/bot';
import { accountName } from '../accounts';
import { modelNameOf } from '../botView';
import type { BotChild, ChildState } from '../kit/contract';
import { COMMITMENT_STATUS, type BotStatus } from '../kit/status';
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

/** Where a job stands. One under way that no agent is on waits: for the bot, a check or a pull request. */
export function standingOf({ status, working }: BotActivityRow): BotStatus {
  return status === 'running' && !working ? 'waiting' : COMMITMENT_STATUS[status];
}

/** Where an agent stands. Between turns it is through only once it handed in its work. */
export function agentState({ state, done }: Child): ChildState {
  if (state !== 'idle') return state;
  return done ? 'finished' : 'waiting';
}

/** An agent on a job, by its own part of it, or by who it is when it has all of it. */
export function agentOf(
  child: Child,
  job: BotActivityRow | undefined,
  snapshot: BotSnapshot,
): BotChild {
  const { chat, role, login, modelId, reasoningEffort, title } = child;
  return {
    chat,
    role,
    provider: login.provider,
    modelName: modelNameOf(snapshot, login, modelId),
    reasoningEffort,
    state: agentState(child),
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
