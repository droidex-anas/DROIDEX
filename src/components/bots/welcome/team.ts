import { BOT_HARNESSES, type BotSnapshot, type ProviderKind } from '@droidex/protocol';
import { PROVIDER_LABELS } from '../../../features/providers/providerIdentity';
import type { AgentStatus, AgentStatuses } from '../../onboarding/agents';
import { signedIn } from '../accounts';

const STATUS_WORD: Record<AgentStatus['state'], string> = {
  checking: 'Checking',
  missing: 'Not installed',
  unavailable: 'Unavailable',
  signin: 'Not signed in',
  // It starts chats of yours, but the bot signs in apart from those.
  ready: 'Not ready for me',
};

/** The bot's own word on an agent, or what the app knows of one it cannot use. */
export function statusWord(
  agent: ProviderKind,
  customize: BotSnapshot['customize'],
  statuses: AgentStatuses,
): string {
  if (signedIn(customize, agent).length > 0) return 'Signed in';
  return STATUS_WORD[statuses[agent].state];
}

const LOOKING = 'Let me see who’s here.';

function stillLooking(statuses: AgentStatuses): boolean {
  return BOT_HARNESSES.some((agent) => statuses[agent].state === 'checking');
}

/** What the bot says when none of the team can do its thinking. */
export function nothingToThinkWithLine(statuses: AgentStatuses): string {
  return stillLooking(statuses)
    ? LOOKING
    : 'I can think with Codex, Claude Code or Droid. Sign in to one when you can.';
}

const COUNT = ['Three', 'Four', 'Five', 'Six', 'Seven', 'Eight'];

/** What the bot says once they are all standing there. */
export function teamLine(team: ProviderKind[], statuses: AgentStatuses): string {
  switch (team.length) {
    case 0:
      return stillLooking(statuses)
        ? LOOKING
        : 'Nobody’s signed in yet. Come and look around anyway.';
    case 1:
      return `Just ${PROVIDER_LABELS[team[0]]} and me. We’ll manage.`;
    case 2:
      return `${PROVIDER_LABELS[team[0]]} and ${PROVIDER_LABELS[team[1]]}. Good start.`;
    default:
      return `${COUNT[team.length - 3]} of you. That’s plenty to get going.`;
  }
}
