// What the bot's agents are doing: the team it started, and an agent asking it
// something on the way.

import type { ReactNode } from 'react';
import type { BotLook, BotMood, ProviderKind } from '@droidex/protocol';
import { PROVIDER_LABELS } from '../../../features/providers/providerIdentity';
import { Button } from '../../ui/Button';
import { BotAvatar } from '../BotAvatar';
import {
  BotCard,
  BotCardHeader,
  BotCardRow,
  HarnessMark,
  ROLE_LABEL,
  Tile,
  effortName,
} from './BotCard';
import type { BotChild } from './contract';
import { CHILD_STATUS, StatusIcon, StatusNote, type BotStatus } from './status';
import { StepText } from './StepText';

export interface StatusLine {
  label: string;
  status: BotStatus;
  /** A few words on where it stands. */
  note?: string;
}

/** Where a piece of work stands, one line per part: a release, a morning's reviews, a triage. */
export function StatusCard({ title, lines }: { title: string; lines: StatusLine[] }) {
  return (
    <BotCard label={title}>
      <BotCardHeader title={title} />
      {lines.map((line) => (
        <BotCardRow
          key={line.label}
          leading={<StatusIcon status={line.status} />}
          title={line.label}
          muted={line.status === 'todo'}
          trailing={line.note && <StatusNote status={line.status}>{line.note}</StatusNote>}
        />
      ))}
    </BotCard>
  );
}

/** Still at it, rather than done or stopped. */
export const LIVE = new Set<BotChild['state']>(['starting', 'running', 'waiting']);

/** The agents at work on one thing. A live one can be stopped from its row. */
export function TeamCard({
  agents,
  onStop,
}: {
  agents: BotChild[];
  onStop: (chat: string) => void;
}) {
  const working = agents.filter((agent) => LIVE.has(agent.state)).length;
  return (
    <BotCard label="Agents at work">
      <BotCardHeader
        title={
          working > 0 ? `${String(working)} of ${String(agents.length)} working` : 'All finished'
        }
      />
      {agents.map((agent) => (
        <AgentRow
          key={agent.chat}
          agent={agent}
          onStop={
            LIVE.has(agent.state)
              ? () => {
                  onStop(agent.chat);
                }
              : undefined
          }
        />
      ))}
    </BotCard>
  );
}

/** One agent: what it works on, what it runs on, and how it is doing. */
export function AgentRow({
  agent,
  runsOn = true,
  onOpen,
  onStop,
}: {
  agent: BotChild;
  /** Says what it runs on, unless something beside it does. */
  runsOn?: boolean;
  /** Shows what it is doing. */
  onOpen?: () => void;
  /** Left out for one that cannot be stopped. */
  onStop?: () => void;
}) {
  const effort = agent.reasoningEffort && effortName(agent.reasoningEffort);
  const about = [runsOn && agent.modelName, runsOn && effort, ROLE_LABEL[agent.role]]
    .filter(Boolean)
    .join(' · ');
  const now = agent.state === 'running' && agent.now;
  return (
    <BotCardRow
      leading={
        <Tile>
          <HarnessMark provider={agent.provider} />
        </Tile>
      }
      title={agent.title}
      detail={now ? <StepText text={now} live /> : about}
      trailing={
        <>
          <StatusIcon status={CHILD_STATUS[agent.state]} />
          {onStop && (
            <Button size="sm" aria-label={`Stop ${agent.title}`} onClick={onStop}>
              Stop
            </Button>
          )}
        </>
      }
      onOpen={onOpen}
    />
  );
}

export interface AgentTurn {
  id: string;
  from: 'agent' | 'bot';
  text: string;
}

/** An agent got stuck on a detail and the bot answered it, so you didn't have to. */
export function AgentTalkCard({
  provider,
  task,
  bot,
  turns,
}: {
  provider: ProviderKind;
  task: string;
  bot: { name: string; look: BotLook; mood: BotMood };
  turns: AgentTurn[];
}) {
  return (
    <BotCard label={`${PROVIDER_LABELS[provider]} and ${bot.name}`}>
      <BotCardHeader
        icon={<HarnessMark provider={provider} />}
        title={
          <>
            <span className="text-primary">{PROVIDER_LABELS[provider]}</span> · {task}
          </>
        }
      />
      <div className="flex flex-col gap-4 px-5 pb-3 pt-2">
        {turns.map((turn) =>
          turn.from === 'agent' ? (
            <Turn
              key={turn.id}
              face={
                <span className="flex size-control-md items-center justify-center rounded-full bg-elevated">
                  <HarnessMark provider={provider} size={14} />
                </span>
              }
              text={turn.text}
            />
          ) : (
            <Turn
              key={turn.id}
              face={<BotAvatar look={bot.look} mood={bot.mood} size={30} cutout="var(--surface)" />}
              text={turn.text}
              note={`Answered by ${bot.name}`}
            />
          ),
        )}
      </div>
    </BotCard>
  );
}

function Turn({ face, text, note }: { face: ReactNode; text: string; note?: string }) {
  return (
    <div className="flex items-start gap-3">
      <span className="flex size-control-md shrink-0 items-center justify-center">{face}</span>
      <div className="min-w-0 flex-1 pt-1.5">
        <p className="text-pretty text-prose text-primary">{text}</p>
        {note && <p className="mt-1 text-body text-muted">{note}</p>}
      </div>
    </div>
  );
}
