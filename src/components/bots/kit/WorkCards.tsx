// What the bot's agents are doing: the team it started, and an agent asking it
// something on the way.

import type { ReactNode } from 'react';
import type { BotLook, BotMood, ProviderKind } from '@droidex/protocol';
import { Square } from '@droidex/icons';
import { PROVIDER_LABELS } from '../../../features/providers/providerIdentity';
import { Button } from '../../ui/Button';
import { Tooltip } from '../../ui/Tooltip';
import { cn } from '../../ui/cn';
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

const LIVE = new Set<BotChild['state']>(['starting', 'running', 'waiting']);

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
      {agents.map((agent) => {
        const effort = agent.reasoningEffort && effortName(agent.reasoningEffort, agent.provider);
        const about = [agent.modelName, effort, ROLE_LABEL[agent.role]].filter(Boolean).join(' · ');
        const now = agent.state === 'running' && agent.now;
        const live = LIVE.has(agent.state);
        return (
          <div key={agent.chat} className="group/agent">
            <BotCardRow
              leading={
                <Tile>
                  <HarnessMark provider={agent.provider} />
                </Tile>
              }
              title={agent.title}
              detail={now ? <StepText text={now} live /> : about}
              trailing={
                // Stop waits behind the status, and takes its place when you reach for it.
                <span className="relative flex size-7 shrink-0 items-center justify-center">
                  <StatusIcon
                    status={CHILD_STATUS[agent.state]}
                    className={cn(
                      live && 'group-focus-within/agent:opacity-0 group-hover/agent:opacity-0',
                    )}
                  />
                  {live && (
                    <Tooltip
                      label="Stop"
                      className="absolute inset-0 flex items-center justify-center opacity-0 focus-within:opacity-100 group-hover/agent:opacity-100"
                    >
                      <Button
                        variant="ghost"
                        size="sm"
                        icon={Square}
                        aria-label={`Stop ${agent.title}`}
                        onClick={() => {
                          onStop(agent.chat);
                        }}
                      />
                    </Tooltip>
                  )}
                </span>
              }
            />
          </div>
        );
      })}
    </BotCard>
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
                <span className="flex size-8 items-center justify-center rounded-full bg-elevated">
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
      <span className="flex size-8 shrink-0 items-center justify-center">{face}</span>
      <div className="min-w-0 flex-1 pt-1.5">
        <p className="text-pretty text-body-lg text-primary">{text}</p>
        {note && <p className="mt-1 text-body text-muted">{note}</p>}
      </div>
    </div>
  );
}
