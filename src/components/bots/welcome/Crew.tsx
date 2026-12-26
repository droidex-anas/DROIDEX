import { useEffect, useRef, type KeyboardEvent, type ReactNode, type Ref } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import type {
  BotDelegation,
  BotReaction,
  BotSnapshot,
  InstallChannel,
  ProviderKind,
} from '@droidex/protocol';
import { bot } from '../../../features/bot/bot';
import {
  PROVIDER_LABELS,
  PROVIDER_MARKS,
  PROVIDER_SIGN_IN_COMMANDS,
} from '../../../features/providers/providerIdentity';
import { ModelIcon } from '../../ModelIcon';
import { Switch } from '../../Switch';
import { canStartChats, installOptions, type AgentStatuses } from '../../onboarding/agents';
import { recheckAgents } from '../../onboarding/useAgentSetup';
import { Button } from '../../ui/Button';
import { cn } from '../../ui/cn';
import { allow, firstToThink, harnessOf, signedIn, whyNotThinking } from '../accounts';
import { BOT_AGENTS, HOME_AGENTS, type HomeAgent } from '../kit/botAgents';
import { sideOf, spotAround, spotAway, spotListed, spotThinking, type Spot } from './crewSpots';
import type { WelcomeStep } from './steps';
import { statusWord } from './team';
import type { WelcomeLayout } from './welcomeLayout';

/** Light things: they land with a small bounce. */
const WALK = { type: 'spring', stiffness: 260, damping: 21 } as const;
/** One that sits out steps back from the others. */
const BACK = { opacity: 0.4, scale: 0.8 };
const FORWARD = { opacity: 1, scale: 1 };

const WELCOME_LINE: Record<ProviderKind, string> = {
  claude: 'Claude Code’s in. Glad to have you.',
  codex: 'Codex is in. Good to see you.',
  droid: 'Droid’s in. This will be fun.',
  opencode: 'OpenCode’s in. Come on over.',
  devin: 'Devin’s in. Nice to have you.',
};

const canThink = (agent: ProviderKind): agent is HomeAgent =>
  HOME_AGENTS.some((other) => other === agent);

const THINKING_LINE: Record<HomeAgent, string> = {
  codex: 'Codex it is. I can work with this.',
  claude: 'Claude Code it is. Oh, that’s nice in here.',
  droid: 'Droid it is. Plenty to choose from.',
};

/**
 * The agents, on stage from the moment you meet them: around the bot, then up
 * to its side to lend it a brain.
 */
export function Crew({
  step,
  arrived,
  team,
  thinksWith,
  layout,
  logins,
  customize,
  statuses,
  channels,
  onLogins,
  onThinksWith,
  say,
}: {
  step: WelcomeStep;
  arrived: number;
  /** Who is on the team, in order. */
  team: ProviderKind[];
  /** The one the bot itself runs on. */
  thinksWith: HomeAgent | null;
  layout: WelcomeLayout;
  logins: BotDelegation['logins'];
  customize: BotSnapshot['customize'];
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
  // The bot signs in on its own account of who is ready, so it looks again when the app's changes.
  const ready = BOT_AGENTS.filter((agent) => canStartChats(statuses[agent])).join();
  useEffect(() => {
    if (gathering) bot.refresh().catch(() => undefined);
  }, [gathering, ready]);

  const { phone } = layout;
  const towards = (index: number): BotReaction => {
    if (phone) return { kind: 'glance', direction: 'down' };
    return { kind: 'glance', direction: sideOf(index) < 0 ? 'left' : 'right' };
  };
  // A phone lists the ones there is something to decide about, and nobody else.
  const agents = phone && thinking ? BOT_AGENTS.filter(canThink) : BOT_AGENTS;
  const chosen = BOT_AGENTS.findIndex((agent) => agent === thinksWith);
  const spot = (index: number): Spot => {
    if (layout.phone) return spotListed(!gathering || index < arrived);
    switch (step) {
      case 'meet':
        return spotAround(index, false, layout.reach);
      case 'team':
        return spotAround(index, index < arrived, layout.reach);
      case 'thinks':
        return spotThinking(index, chosen, layout);
      case 'yours':
        return spotAway(index, layout.feet);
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
      data-step={step}
    >
      {agents.map((agent, index) => {
        const { scale, ...place } = spot(index);
        const accounts = signedIn(customize, agent);
        const canJoin = accounts.length > 0;
        const on = team.includes(agent);
        let details: ReactNode = null;
        if (gathering && index < arrived) {
          details = (
            <Joining
              agent={agent}
              on={on}
              canJoin={canJoin}
              word={statusWord(agent, customize, statuses)}
              command={canJoin ? undefined : setUpCommand(agent, statuses, channels)}
              onToggle={(enabled) => {
                const next = allow(logins, accounts, enabled);
                if (!firstToThink(customize, next) && firstToThink(customize, logins)) {
                  say(`I need ${PROVIDER_LABELS[agent]} to think with. Add another one first.`);
                  return;
                }
                onLogins(next);
                say(
                  enabled
                    ? WELCOME_LINE[agent]
                    : `Okay, ${PROVIDER_LABELS[agent]} sits this one out.`,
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
              name={PROVIDER_LABELS[agent]}
              chosen={agent === thinksWith}
              unready={
                whyNotThinking(customize, logins, agent) &&
                (canJoin ? 'Not on the team' : statusWord(agent, customize, statuses))
              }
              // With nothing chosen the group still needs a way in.
              tabStop={agent === (thinksWith ?? HOME_AGENTS[0])}
              onChoose={() => {
                if (on) thinkWith(agent);
                else if (canJoin)
                  say(
                    `${PROVIDER_LABELS[agent]} is sitting this one out. You can switch it on a step back.`,
                  );
                else
                  say(
                    harnessOf(customize, agent)?.logins.at(0)?.reason ??
                      `I can’t think with ${PROVIDER_LABELS[agent]} until it’s set up.`,
                  );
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
            <label className="bot-welcome-agent relative flex flex-col items-center">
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
                  <ModelIcon provider={PROVIDER_MARKS[agent]} size={phone ? 20 : 30} />
                </motion.span>
              </motion.span>
              <AnimatePresence initial={false} mode="popLayout">
                {details && (
                  <motion.span
                    key={step}
                    initial={{ opacity: 0 }}
                    animate={{ opacity: 1, transition: { duration: 0.2 } }}
                    exit={{ opacity: 0, transition: { duration: 0.09 } }}
                    className="bot-welcome-details flex flex-col items-center"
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
  canJoin,
  word,
  command,
  onToggle,
  say,
}: {
  agent: ProviderKind;
  on: boolean;
  canJoin: boolean;
  /** Where it stands, in a word or two. */
  word: string;
  /** What gets it ready, to run in a terminal. */
  command: string | undefined;
  onToggle: (enabled: boolean) => void;
  say: (line: string, reaction?: BotReaction) => void;
}) {
  const name = PROVIDER_LABELS[agent];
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
      <span className="text-body text-muted">{word}</span>
      <span className="mt-2 flex h-control-sm items-center">
        {canJoin && <Switch label={name} checked={on} onChange={onToggle} />}
        {command && (
          <Button
            size="sm"
            className="touch-target"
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
  agent: ProviderKind,
  statuses: AgentStatuses,
  channels: readonly InstallChannel[],
): string | undefined {
  const { state } = statuses[agent];
  if (state === 'signin') return PROVIDER_SIGN_IN_COMMANDS[agent];
  if (state === 'missing') return installOptions(agent, channels).at(0)?.command;
  return undefined;
}
