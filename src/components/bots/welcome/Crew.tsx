import { useEffect, useRef, type KeyboardEvent, type ReactNode, type Ref } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import type { BotReaction, InstallChannel } from '@droidex/protocol';
import { PROVIDER_SIGN_IN_COMMANDS } from '../../../features/providers/providerIdentity';
import { ModelIcon } from '../../ModelIcon';
import { Switch } from '../../Switch';
import { installOptions, type AgentStatuses } from '../../onboarding/agents';
import { recheckAgents } from '../../onboarding/useAgentSetup';
import { Button } from '../../ui/Button';
import { cn } from '../../ui/cn';
import {
  AGENT_LABELS,
  AGENT_MARKS,
  BOT_AGENTS,
  HOME_AGENTS,
  type BotAgent,
  type HomeAgent,
} from '../kit/botAgents';
import type { BotDelegation } from '../kit/contract';
import { sideOf, spotAround, spotAway, spotOnBranch, spotThinking, type Spot } from './crewSpots';
import type { WelcomeStep } from './steps';
import { allow, canJoin, statusOf, statusWord, whyNotThinking, type CrewStatus } from './team';

/** Light things: they land with a small bounce. */
const WALK = { type: 'spring', stiffness: 260, damping: 21 } as const;
/** One that sits out steps back from the others. */
const BACK = { opacity: 0.4, scale: 0.8 };
const FORWARD = { opacity: 1, scale: 1 };

const WELCOME_LINE: Record<BotAgent, string> = {
  claude: 'Claude Code’s in. Glad to have you.',
  codex: 'Codex is in. Good to see you.',
  droid: 'Droid’s in. This will be fun.',
  grok: 'Grok Build’s in. Hello, you.',
  opencode: 'OpenCode’s in. Come on over.',
  devin: 'Devin’s in. Nice to have you.',
};

const towards = (index: number): BotReaction => ({
  kind: 'glance',
  direction: sideOf(index) < 0 ? 'left' : 'right',
});

const canThink = (agent: BotAgent): agent is HomeAgent =>
  HOME_AGENTS.some((other) => other === agent);

const THINKING_LINE: Record<HomeAgent, string> = {
  codex: 'Codex it is. I can work with this.',
  claude: 'Claude Code it is. Oh, that’s nice in here.',
  droid: 'Droid it is. Plenty to choose from.',
};

/**
 * The agents, on stage from the moment you meet them: around the bot, then up
 * to its side to lend it a brain, then each out on its branch.
 */
export function Crew({
  step,
  arrived,
  team,
  thinksWith,
  working,
  feet,
  logins,
  statuses,
  channels,
  onLogins,
  onThinksWith,
  say,
}: {
  step: WelcomeStep;
  arrived: number;
  /** Who is on the team, in order. */
  team: BotAgent[];
  /** The one the bot itself runs on. */
  thinksWith: HomeAgent | null;
  /** There is a project for them to work in. */
  working: boolean;
  feet: number;
  logins: BotDelegation['logins'];
  statuses: AgentStatuses;
  channels: readonly InstallChannel[];
  onLogins: (logins: BotDelegation['logins']) => void;
  onThinksWith: (agent: HomeAgent) => void;
  say: (line: string, reaction?: BotReaction) => void;
}) {
  const gathering = step === 'team';
  const thinking = step === 'thinks';
  // Signing in happens in a terminal, so look again each time you come back from one.
  useEffect(() => {
    if (!gathering) return;
    recheckAgents();
    window.addEventListener('focus', recheckAgents);
    return () => {
      window.removeEventListener('focus', recheckAgents);
    };
  }, [gathering]);

  const chosen = BOT_AGENTS.findIndex((agent) => agent === thinksWith);
  const spot = (agent: BotAgent, index: number): Spot => {
    switch (step) {
      case 'meet':
        return spotAround(index, false);
      case 'team':
        return spotAround(index, index < arrived);
      case 'thinks':
        return spotThinking(index, chosen, feet);
      case 'place':
        return spotOnBranch(index, working ? team.indexOf(agent) : -1, team.length, feet);
      case 'yours':
        return spotAway(index, feet);
    }
  };

  const thinkWith = (agent: HomeAgent) => {
    if (agent === thinksWith) return;
    onThinksWith(agent);
    say(THINKING_LINE[agent], { kind: 'hop' });
  };
  // A radio group: the arrows move the choice and the focus together.
  const radios = useRef<Partial<Record<HomeAgent, HTMLButtonElement | null>>>({});
  const onArrows = (event: KeyboardEvent) => {
    const move = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
    if (!thinking || !thinksWith || move === undefined) return;
    event.preventDefault();
    const ready = team.filter(canThink);
    const next = ready[(ready.indexOf(thinksWith) + move + ready.length) % ready.length];
    thinkWith(next);
    radios.current[next]?.focus();
  };

  return (
    <ul
      role={thinking ? 'radiogroup' : undefined}
      aria-label={thinking ? 'Thinks with' : 'Agents'}
      aria-hidden={!gathering && !thinking}
      onKeyDown={onArrows}
      className="bot-welcome-crew"
      data-choosing={gathering || thinking || undefined}
    >
      {BOT_AGENTS.map((agent, index) => {
        const { scale, ...place } = spot(agent, index);
        const status = statusOf(agent, statuses);
        const on = team.includes(agent);
        let details: ReactNode = null;
        if (gathering && index < arrived) {
          details = (
            <Joining
              agent={agent}
              on={on}
              status={status}
              channels={channels}
              onToggle={(enabled) => {
                onLogins(allow(logins, agent, enabled));
                say(
                  enabled ? WELCOME_LINE[agent] : `Okay, ${AGENT_LABELS[agent]} sits this one out.`,
                  towards(index),
                );
              }}
              say={(line, reaction = towards(index)) => {
                say(line, reaction);
              }}
            />
          );
        } else if (thinking && canThink(agent)) {
          details = (
            <Brain
              ref={(radio) => {
                radios.current[agent] = radio;
              }}
              name={AGENT_LABELS[agent]}
              chosen={agent === thinksWith}
              unready={whyNotThinking(agent, team, statuses)}
              // With nothing chosen the group still needs a way in.
              tabStop={agent === (thinksWith ?? HOME_AGENTS[0])}
              onChoose={() => {
                if (on) thinkWith(agent);
                else if (canJoin(status))
                  say(
                    `${AGENT_LABELS[agent]} is sitting this one out. You can switch it on a step back.`,
                  );
                else say(`I can’t think with ${AGENT_LABELS[agent]} until it’s set up.`);
              }}
            />
          );
        }
        return (
          <motion.li
            key={agent}
            role={thinking ? 'none' : undefined}
            initial={false}
            animate={place}
            transition={WALK}
          >
            {/* The label makes the whole figure press the control inside it. */}
            <label className="relative flex flex-col items-center">
              <motion.span
                aria-hidden="true"
                initial={false}
                animate={{ scale }}
                transition={WALK}
                className="flex"
              >
                <motion.span
                  initial={false}
                  animate={on || !details ? FORWARD : BACK}
                  transition={WALK}
                  data-chosen={(thinking && agent === thinksWith) || undefined}
                  className="bot-welcome-tile origin-bottom"
                >
                  <ModelIcon provider={AGENT_MARKS[agent]} size={30} />
                </motion.span>
              </motion.span>
              <AnimatePresence initial={false} mode="popLayout">
                {details && (
                  <motion.span
                    key={step}
                    initial={{ opacity: 0 }}
                    animate={{ opacity: 1, transition: { duration: 0.2 } }}
                    exit={{ opacity: 0, transition: { duration: 0.09 } }}
                    className="flex flex-col items-center"
                  >
                    {details}
                  </motion.span>
                )}
              </AnimatePresence>
            </label>
          </motion.li>
        );
      })}
    </ul>
  );
}

/** Under an agent while the team gathers: its name, where it stands and its switch. */
function Joining({
  agent,
  on,
  status,
  channels,
  onToggle,
  say,
}: {
  agent: BotAgent;
  on: boolean;
  status: CrewStatus;
  channels: readonly InstallChannel[];
  onToggle: (enabled: boolean) => void;
  say: (line: string, reaction?: BotReaction) => void;
}) {
  const name = AGENT_LABELS[agent];
  const command = setUpCommand(agent, status, channels);
  const copyCommand = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      say(`Copied. Run that in a terminal and ${name} can join us.`);
    } catch {
      say('That didn’t copy. Try it once more?', { kind: 'wince' });
    }
  };
  return (
    <>
      <span className="mt-2.5 text-body-strong text-primary">{name}</span>
      <span className={`text-body ${status.state === 'checking' ? 'shimmer-text' : 'text-muted'}`}>
        {statusWord(status)}
      </span>
      <span className="mt-2 flex h-control-sm items-center">
        {canJoin(status) && <Switch label={name} checked={on} onChange={onToggle} />}
        {command && (
          <Button
            size="sm"
            aria-label={`Set up ${name}`}
            onClick={() => {
              void copyCommand(command);
            }}
          >
            Set up
          </Button>
        )}
      </span>
    </>
  );
}

/** Under an agent the bot can think with: its name, or why it can't right now. */
function Brain({
  ref,
  name,
  chosen,
  unready,
  tabStop,
  onChoose,
}: {
  ref: Ref<HTMLButtonElement>;
  name: string;
  chosen: boolean;
  unready: string | null;
  tabStop: boolean;
  onChoose: () => void;
}) {
  return (
    <button
      ref={ref}
      type="button"
      role="radio"
      aria-checked={chosen}
      aria-label={unready ? `${name}, ${unready}` : name}
      aria-disabled={unready !== null || undefined}
      tabIndex={tabStop ? 0 : -1}
      onClick={onChoose}
      className={cn(
        'mt-1.5 flex flex-col items-center rounded-md px-2 py-1 text-body-strong transition-colors duration-quick ease-out',
        unready && 'text-muted',
        !unready && (chosen ? 'text-primary' : 'text-secondary'),
      )}
    >
      {name}
      {unready && <span className="text-body">{unready}</span>}
    </button>
  );
}

/** What gets an agent ready: its installer, or its own sign-in. */
function setUpCommand(
  agent: BotAgent,
  status: CrewStatus,
  channels: readonly InstallChannel[],
): string | undefined {
  if (agent === 'grok' || canJoin(status)) return undefined;
  if (status.state === 'signin') return PROVIDER_SIGN_IN_COMMANDS[agent];
  if (status.state === 'missing') return installOptions(agent, channels).at(0)?.command;
  return undefined;
}
