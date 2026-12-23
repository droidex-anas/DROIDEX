import { canStartChats, type AgentStatus, type AgentStatuses } from '../../onboarding/agents';
import { AGENT_LABELS, BOT_AGENTS, type BotAgent, type HomeAgent } from '../kit/botAgents';
import type { BotDelegation } from '../kit/contract';

type Logins = BotDelegation['logins'];

/** Where an agent stands on this Mac, or `unknown` for one the app cannot check. */
export type CrewStatus = AgentStatus | { state: 'unknown' };

export function statusOf(agent: BotAgent, statuses: AgentStatuses): CrewStatus {
  return agent === 'grok' ? { state: 'unknown' } : statuses[agent];
}

/** Whether it can be switched on: nothing the app knows stands in its way. */
export function canJoin(status: CrewStatus): boolean {
  return status.state === 'unknown' || canStartChats(status);
}

const STATUS_WORD: Record<CrewStatus['state'], string> = {
  checking: 'Checking',
  missing: 'Not installed',
  unavailable: 'Unavailable',
  signin: 'Not signed in',
  ready: 'Signed in',
  unknown: 'Can’t check yet',
};

export function statusWord(status: CrewStatus): string {
  return status.state !== 'unknown' && canJoin(status)
    ? STATUS_WORD.ready
    : STATUS_WORD[status.state];
}

function isAllowed(logins: Logins, agent: BotAgent): boolean {
  return logins.find(({ login }) => login.provider === agent)?.enabled ?? true;
}

export function allow(logins: Logins, agent: BotAgent, enabled: boolean): Logins {
  return [
    ...logins.filter(({ login }) => login.provider !== agent),
    { login: { provider: agent }, enabled },
  ];
}

/** Everyone who can join and is switched on. */
export function onTheTeam(logins: Logins, statuses: AgentStatuses): BotAgent[] {
  return BOT_AGENTS.filter(
    (agent) => canJoin(statusOf(agent, statuses)) && isAllowed(logins, agent),
  );
}

/** Why the bot cannot think with this agent, or null when it can. */
export function whyNotThinking(
  agent: HomeAgent,
  team: readonly BotAgent[],
  statuses: AgentStatuses,
): string | null {
  if (team.includes(agent)) return null;
  const status = statusOf(agent, statuses);
  return canJoin(status) ? 'Not on the team' : statusWord(status);
}

const LOOKING = 'Let me see who’s here.';

function stillLooking(statuses: AgentStatuses): boolean {
  return BOT_AGENTS.some((agent) => statusOf(agent, statuses).state === 'checking');
}

/** What the bot says when none of the team can do its thinking. */
export function nothingToThinkWithLine(statuses: AgentStatuses): string {
  return stillLooking(statuses)
    ? LOOKING
    : 'I can think with Codex, Claude Code or Droid. Sign in to one when you can.';
}

const COUNT = ['Three', 'Four', 'Five'];

/** What the bot says once they are all standing there, counting only those it can see. */
export function teamLine(team: BotAgent[], statuses: AgentStatuses): string {
  const here = team.filter((agent) => statusOf(agent, statuses).state !== 'unknown');
  if (here.length === 0) {
    return stillLooking(statuses)
      ? LOOKING
      : 'Nobody’s signed in yet. Come and look around anyway.';
  }
  switch (here.length) {
    case 1:
      return `Just ${AGENT_LABELS[here[0]]} and me. We’ll manage.`;
    case 2:
      return `${AGENT_LABELS[here[0]]} and ${AGENT_LABELS[here[1]]}. Good start.`;
    default:
      return `${COUNT[here.length - 3]} of you. That’s plenty to get going.`;
  }
}
