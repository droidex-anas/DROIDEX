import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import { AnimatePresence, LayoutGroup, motion } from 'framer-motion';
import type { BotReaction } from '@droidex/protocol';
import { ArrowLeft } from '@droidex/icons';
import { useOnboarding } from '../../../hooks/useOnboarding';
import { wrapTabFocus } from '../../../lib/focusTrap';
import { EASE_SMOOTH_OUT, TRANSITION, prefersReducedMotion } from '../../../lib/motion';
import { WINDOW_CONTROLS_LEAD_PX } from '../../../lib/windowChrome';
import { useAgentSetup } from '../../onboarding/useAgentSetup';
import { Button } from '../../ui/Button';
import { pushEscapeLayer } from '../../ui/escapeStack';
import { reactBot } from '../botReactions';
import { botChatSnapshot, type BotWelcomeChoices } from '../chat/chatStore';
import type { BotDelegation } from '../kit/contract';
import { homeSettings, useHome } from '../chat/useHome';
import { Crew } from './Crew';
import { MeetStep } from './MeetStep';
import { NOWHERE_LINE, PlaceStep } from './PlaceStep';
import { STEPS, type WelcomeStep } from './steps';
import { BOT_AGENTS } from '../kit/botAgents';
import { canJoin, nothingToThinkWithLine, onTheTeam, statusOf, teamLine } from './team';
import { ThinksStep } from './ThinksStep';
import { useCheckouts } from './useCheckouts';
import { useGathering } from './useGathering';
import { WELCOME_BOT_ID, WelcomeFace, WelcomeSpeech } from './WelcomeFace';
import { useWelcomeLayout } from './welcomeLayout';
import { YoursStep } from './YoursStep';

const WAKE_MS = 900;
const NAME_LIMIT = 24;
const DEFAULT_NAME = 'Bot';
/** It leans against the one it thinks with, who stands to its left. */
const LEAN_ON_CHOSEN = -0.5;

/** How the bot takes each step as it comes. The team it looks at one by one instead. */
const ON_STEP: Partial<Record<WelcomeStep, BotReaction>> = {
  thinks: { kind: 'attend' },
  place: { kind: 'hop' },
  yours: { kind: 'attend' },
};

/** Words and scenes leave quickly and rise in, never sliding across. */
const CHANGE = {
  initial: { opacity: 0, y: 8 },
  animate: { opacity: 1, y: 0, transition: { duration: 0.28, ease: EASE_SMOOTH_OUT } },
  exit: { opacity: 0, y: -6, transition: { duration: 0.12, ease: 'easeIn' } },
} as const;

/**
 * Meeting the bot, as someone joining your team: one question at a time, each
 * with a good answer already picked, so Return alone gets you to the chat.
 */
export default function BotWelcome({
  awakeAlready,
  onSkip,
  onFinish,
}: {
  /** The intro film leaves the bot awake, standing where the first step has it. */
  awakeAlready: boolean;
  onSkip: () => void;
  onFinish: (choices: BotWelcomeChoices) => void;
}) {
  const layout = useWelcomeLayout();
  const controller = useOnboarding();
  const { statuses } = useAgentSetup(controller);
  const checkouts = useCheckouts();
  const awake = useWaking(awakeAlready);

  const [at, setAt] = useState(0);
  const [name, setName] = useState(() => botChatSnapshot().name);
  const [look, setLook] = useState(() => botChatSnapshot().look);
  const [delegation, setDelegation] = useState(() => botChatSnapshot().delegation);
  const [pickedHome, setPickedHome] = useState(() => botChatSnapshot().home);
  // Until you choose, the project you have at the top is a fair guess.
  const [chosen, setChosen] = useState<string[] | null>(null);
  /** The bot's answer to your last choice; each step opens with a line of its own. */
  const [answer, setAnswer] = useState<string | null>(null);

  const step = STEPS[at];
  const workspaces = chosen ?? checkouts.slice(0, 1);
  const team = onTheTeam(delegation.logins, statuses);
  const home = useHome(pickedHome, team);
  const { arrived, gathered, lean } = useGathering(step === 'team');
  const patch = (change: Partial<BotDelegation>) => {
    setDelegation((current) => ({ ...current, ...change }));
  };
  const say = useCallback((line: string, reaction?: BotReaction) => {
    setAnswer(line);
    if (reaction) reactBot(WELCOME_BOT_ID, reaction);
  }, []);
  const go = (next: number) => {
    setAnswer(null);
    setAt(next);
    const reaction = ON_STEP[STEPS[next]];
    if (reaction) reactBot(WELCOME_BOT_ID, reaction);
  };
  const next = () => {
    if (at < STEPS.length - 1) {
      go(at + 1);
      return;
    }
    onFinish({
      name: name.trim() || DEFAULT_NAME,
      look,
      delegation: { ...delegation, workspaces },
      team,
      home: home && homeSettings(home),
    });
  };

  useEffect(() => {
    if (at === 0) return;
    return pushEscapeLayer(() => {
      go(at - 1);
    });
  }, [at]);

  // Someone signing in outdates whatever it said last.
  const joinable = BOT_AGENTS.filter((agent) => canJoin(statusOf(agent, statuses))).join();
  useEffect(() => {
    setAnswer(null);
  }, [joinable]);

  // Its eyes go with its body while the team comes on: over to one side, then the other.
  const side = Math.sign(lean);
  useEffect(() => {
    if (side === 0) return;
    reactBot(WELCOME_BOT_ID, { kind: 'glance', direction: side < 0 ? 'left' : 'right' });
  }, [side]);

  let title: ReactNode;
  let line: string;
  let scene: ReactNode = null;
  switch (step) {
    case 'meet':
      title = (
        <>
          Hi, I’m{' '}
          <NameInTitle
            name={name}
            onName={(value) => {
              setName(value);
              const trimmed = value.trim();
              say(trimmed ? `${trimmed}. I like it.` : 'Take your time.');
            }}
          />
        </>
      );
      line = 'I’m new here. My name and my face are up to you.';
      scene = (
        <MeetStep
          look={look}
          onLook={(picked) => {
            setLook(picked);
            say('Oh, this feels like me.', { kind: 'nod' });
          }}
        />
      );
      break;
    case 'team':
      title = 'I work with the agents you already have';
      line = gathered ? teamLine(team, statuses) : 'Over here, everyone.';
      break;
    case 'thinks':
      title = 'Pick my brain';
      line = home
        ? 'This is what I think with. The team still writes the code.'
        : nothingToThinkWithLine(statuses);
      scene = <ThinksStep home={home} onHome={setPickedHome} say={say} />;
      break;
    case 'place':
      title = 'Which projects can I work in?';
      line =
        workspaces.length > 0
          ? 'I only stand on main. The work happens on branches.'
          : NOWHERE_LINE;
      scene = (
        <PlaceStep
          checkouts={checkouts}
          workspaces={workspaces}
          teamSize={team.length}
          feet={layout.feet}
          onWorkspaces={setChosen}
          say={say}
        />
      );
      break;
    case 'yours':
      title = 'I won’t merge without you';
      line = 'Same goes for deploying, publishing and spending.';
      scene = (
        <YoursStep
          share={delegation.quotaShare}
          onShare={(quotaShare) => {
            patch({ quotaShare });
          }}
          say={say}
        />
      );
      break;
  }

  const root = useRef<HTMLDivElement>(null);
  // Return is the button at the bottom wherever you are, except on a plain
  // button you moved to with the keyboard, which it presses. Switches and
  // choices keep Space for themselves.
  const onKeyDown = (event: KeyboardEvent) => {
    // An open menu has its own keys, and React hands them on to here too.
    if (event.target instanceof Node && !root.current?.contains(event.target)) return;
    wrapTabFocus(event, root.current);
    if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) return;
    const button = event.target instanceof Element ? event.target.closest('button') : null;
    if (button?.matches(':focus-visible:not([role], [aria-pressed])')) return;
    event.preventDefault();
    if (awake) next();
  };

  return (
    <LayoutGroup id="bot-chat">
      <div
        ref={root}
        role="dialog"
        aria-modal="true"
        aria-labelledby="bot-welcome-title"
        onKeyDown={onKeyDown}
        className="absolute inset-0"
      >
        <header
          data-electron-drag-region
          style={{ paddingLeft: WINDOW_CONTROLS_LEAD_PX }}
          className="flex h-9 items-center justify-between pr-1.5"
        >
          {at > 0 ? (
            <Button
              variant="ghost"
              size="sm"
              icon={ArrowLeft}
              aria-label="Back"
              onClick={() => {
                go(at - 1);
              }}
            />
          ) : (
            <span />
          )}
          <Button variant="ghost" size="sm" onClick={onSkip}>
            Skip
          </Button>
        </header>
        <Progress at={at} />

        <WelcomeFace
          look={look}
          line={awake ? (answer ?? line) : null}
          lean={step === 'thinks' && home ? LEAN_ON_CHOSEN : lean}
          layout={layout}
        />

        {awake && (
          <motion.div
            className="bot-welcome-stage"
            style={{ zoom: layout.scale }}
            exit={{ opacity: 0, transition: TRANSITION.close }}
          >
            <div className="bot-welcome-title" style={{ top: layout.titleTop }}>
              <AnimatePresence mode="wait">
                <motion.div key={step} {...CHANGE}>
                  <StepTitle at={at}>{title}</StepTitle>
                </motion.div>
              </AnimatePresence>
            </div>
            <WelcomeSpeech line={answer ?? line} top={layout.speechTop} />
            <div className="bot-welcome-scene" style={{ top: layout.sceneTop }}>
              <Crew
                step={step}
                arrived={arrived}
                team={team}
                thinksWith={home?.provider ?? null}
                working={workspaces.length > 0}
                feet={layout.feet}
                logins={delegation.logins}
                statuses={statuses}
                channels={controller.env?.availableChannels ?? []}
                onLogins={(logins) => {
                  patch({ logins });
                }}
                onThinksWith={(provider) => {
                  setPickedHome({ login: { provider } });
                }}
                say={say}
              />
              <AnimatePresence mode="wait">
                <motion.div key={step} {...CHANGE} className="h-full">
                  {scene}
                </motion.div>
              </AnimatePresence>
            </div>
            <motion.div
              initial={CHANGE.initial}
              animate={CHANGE.animate}
              className="absolute inset-x-0 flex justify-center"
              style={{ top: layout.actionTop }}
            >
              <Button variant="primary" size="lg" className="w-40" onClick={next}>
                {at === STEPS.length - 1 ? 'Say hi' : 'Continue'}
              </Button>
            </motion.div>
          </motion.div>
        )}
      </div>
    </LayoutGroup>
  );
}

/** Asleep for a moment, so you see it wake; the film leaves it awake. */
function useWaking(awakeAlready: boolean): boolean {
  const [awake, setAwake] = useState(awakeAlready || prefersReducedMotion());
  useEffect(() => {
    if (awake) return;
    const timer = setTimeout(() => {
      setAwake(true);
      reactBot(WELCOME_BOT_ID, { kind: 'hop' });
    }, WAKE_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [awake]);
  return awake;
}

/** Each step's question takes the focus as it arrives, so it is read out. */
function StepTitle({ at, children }: { at: number; children: ReactNode }) {
  const title = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    title.current?.focus({ preventScroll: true });
  }, []);
  return (
    <h1
      ref={title}
      id="bot-welcome-title"
      tabIndex={-1}
      className="text-hero text-primary outline-none short:text-headline"
    >
      {children}
      <span className="sr-only">{`Step ${String(at + 1)} of ${String(STEPS.length)}`}</span>
    </h1>
  );
}

/** Its name, edited where it reads. */
function NameInTitle({ name, onName }: { name: string; onName: (name: string) => void }) {
  return (
    <input
      value={name}
      maxLength={NAME_LIMIT}
      aria-label="Name"
      placeholder={DEFAULT_NAME}
      spellCheck={false}
      onChange={(event) => {
        onName(event.target.value);
      }}
      className="bot-welcome-name field-sizing-content"
    />
  );
}

/** Where you are, as five dots. */
function Progress({ at }: { at: number }) {
  const state = (index: number) => {
    if (index === at) return 'here';
    return index < at ? 'done' : undefined;
  };
  return (
    <div aria-hidden="true" className="bot-welcome-progress">
      {STEPS.map((step, index) => (
        <span key={step} data-state={state(index)} />
      ))}
    </div>
  );
}
