import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import { AnimatePresence, LayoutGroup, motion } from 'framer-motion';
import {
  BOT_DEFAULT_NAME,
  BOT_NAME_LIMIT,
  type BotReaction,
  type BotSnapshot,
} from '@droidex/protocol';
import { ArrowLeft, Play } from '@droidex/icons';
import { mainRowLeadPx } from '../../../features/tabs/tabStrip';
import { useOnboarding } from '../../../hooks/useOnboarding';
import { useStoreSelector } from '../../../hooks/useStore';
import { wrapTabFocus } from '../../../lib/focusTrap';
import { EASE_SMOOTH_OUT, TRANSITION, prefersReducedMotion } from '../../../lib/motion';
import { WINDOW_CONTROLS_LEAD_PX } from '../../../lib/windowChrome';
import { SetupTitle } from '../../onboarding/SetupTitle';
import { useAgentSetup } from '../../onboarding/useAgentSetup';
import { Button } from '../../ui/Button';
import { onTheTeam } from '../accounts';
import { reactBot } from '../botReactions';
import { lookOf, nameOf } from '../botView';
import { whyNot } from '../chat/act';
import { coverWithWelcome } from '../botChatOpen';
import { setBotUi, useBotUi } from '../chat/botUi';
import { useBotEscape } from '../chat/useBotEscape';
import { HOME_AGENTS } from '../kit/botAgents';
import { Crew } from './Crew';
import { finishWelcome } from './finishWelcome';
import { MeetStep } from './MeetStep';
import { PhoneStage } from './PhoneStage';
import { STEPS, type WelcomeStep } from './steps';
import { nothingToThinkWithLine, teamLine } from './team';
import { ThinksStep } from './ThinksStep';
import { useGathering } from './useGathering';
import { useHomeDraft } from './useHomeDraft';
import { WELCOME_BOT_ID, WelcomeFace, WelcomeSpeech } from './WelcomeFace';
import { useWelcomeLayout } from './welcomeLayout';
import { YoursStep } from './YoursStep';

const WAKE_MS = 900;
/** It leans against the one it thinks with, who stands to its left. */
const LEAN_ON_CHOSEN = -0.5;

/** How the bot takes each step as it comes. The team it looks at one by one instead. */
const ON_STEP: Partial<Record<WelcomeStep, BotReaction>> = {
  thinks: { kind: 'attend' },
  yours: { kind: 'attend' },
};
/** On a phone the team is a list under it. */
const AT_THE_LIST: BotReaction = { kind: 'glance', direction: 'down' };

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
  snapshot,
  place,
  awakeAlready,
  leaving = false,
  onLeave,
  onLeft,
  onMet,
}: {
  snapshot: BotSnapshot;
  /** Over the whole window the first time, else in the bot's own pane beside the sidebar. */
  place: 'window' | 'pane';
  /** The intro film leaves the bot awake, standing where the first step has it. */
  awakeAlready: boolean;
  /** You left it for later, and the bot is on its way to the sidebar. */
  leaving?: boolean;
  /** Over the window you can leave it for later. */
  onLeave?: () => void;
  /** The bot is in its row. */
  onLeft?: () => void;
  onMet?: () => void;
}) {
  const root = useRef<HTMLDivElement>(null);
  const layout = useWelcomeLayout(root);
  const { phone } = layout;
  const inPane = place === 'pane';
  const leadPx = useStoreSelector(mainRowLeadPx);
  const controller = useOnboarding();
  const { statuses } = useAgentSetup(controller);
  const awake = useWaking(awakeAlready);

  const [at, setAt] = useState(0);
  const { picked, finishing } = useBotUi();
  const { name, look } = picked ?? { name: nameOf(snapshot), look: lookOf(snapshot) };
  const [logins, setLogins] = useState(snapshot.delegation.logins);
  const [quotaShare, setQuotaShare] = useState(snapshot.delegation.quotaShare);
  /** The bot's answer to your last choice; each step opens with a line of its own. */
  const [answer, setAnswer] = useState<string | null>(null);

  const step = STEPS[at];
  const { customize } = snapshot;
  const team = onTheTeam(customize, logins);
  const { home, onAgent, onHome } = useHomeDraft(snapshot, logins);
  const { arrived, gathered, lean: leanToTeam } = useGathering(step === 'team');
  // On a phone nobody stands beside it to lean over to.
  let lean = 0;
  if (!phone) lean = step === 'thinks' && home ? LEAN_ON_CHOSEN : leanToTeam;
  const say = useCallback((line: string, reaction?: BotReaction) => {
    setAnswer(line);
    if (reaction) reactBot(WELCOME_BOT_ID, reaction);
  }, []);
  const go = (next: number) => {
    setAnswer(null);
    setAt(next);
    const reaction = phone && STEPS[next] === 'team' ? AT_THE_LIST : ON_STEP[STEPS[next]];
    if (reaction) reactBot(WELCOME_BOT_ID, reaction);
  };
  const finish = async (hello: boolean) => {
    setBotUi({ finishing: true });
    say('One moment, I’m settling in.');
    try {
      await finishWelcome({
        name: name.trim() || BOT_DEFAULT_NAME,
        look,
        delegation: { logins, quotaShare },
        home: home && {
          login: home.login,
          modelId: home.model?.id,
          reasoningEffort: home.effort,
        },
        hello,
      });
      setBotUi({ picked: null, finishing: false });
      onMet?.();
    } catch (error) {
      setBotUi({ finishing: false });
      say(whyNot(error), { kind: 'wince' });
    }
  };
  const next = () => {
    if (finishing) return;
    if (at < STEPS.length - 1) go(at + 1);
    else void finish(true);
  };

  useBotEscape(
    () => {
      go(at - 1);
    },
    at > 0 && !finishing,
  );

  // Someone signing in outdates whatever it said last.
  const joinable = customize.flatMap((one) => one.logins.filter((login) => login.connected)).length;
  useEffect(() => {
    setAnswer(null);
  }, [joinable]);

  // Its eyes go with its body while the team comes on: over to one side, then the other.
  const side = phone ? 0 : Math.sign(leanToTeam);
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
              setBotUi({ picked: { name: value, look } });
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
          onLook={(value) => {
            setBotUi({ picked: { name, look: value } });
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
      scene = <ThinksStep phone={phone} home={home} onHome={onHome} say={say} />;
      break;
    case 'yours':
      title = 'I won’t merge without you';
      line = 'Same goes for deploying, publishing and spending.';
      scene = <YoursStep share={quotaShare} onShare={setQuotaShare} say={say} />;
      break;
  }

  // Return is the button at the bottom wherever you are, except on a plain
  // button you moved to with the keyboard, which it presses. Switches and
  // choices keep Space for themselves.
  const onKeyDown = (event: KeyboardEvent) => {
    // An open menu has its own keys, and React hands them on to here too.
    if (event.target instanceof Node && !root.current?.contains(event.target)) return;
    if (!inPane) wrapTabFocus(event, root.current);
    if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) return;
    const button = event.target instanceof Element ? event.target.closest('button') : null;
    if (button?.matches(':focus-visible:not([role], [aria-pressed])')) return;
    event.preventDefault();
    if (awake) next();
  };

  // The words wait for the bot to be there to say them.
  const wordsDelay = inPane ? 0.45 : 0;
  const heading = (
    <AnimatePresence mode="wait">
      <motion.div key={step} {...CHANGE}>
        <StepTitle at={at}>{title}</StepTitle>
      </motion.div>
    </AnimatePresence>
  );
  const crew = (
    <Crew
      step={step}
      arrived={arrived}
      team={team}
      thinksWith={HOME_AGENTS.find((agent) => agent === home?.login.provider) ?? null}
      layout={layout}
      logins={logins}
      customize={customize}
      statuses={statuses}
      channels={controller.env?.availableChannels ?? []}
      onLogins={setLogins}
      onThinksWith={onAgent}
      say={say}
    />
  );
  const action = (
    <Button variant="primary" size="lg" className="w-40" loading={finishing} onClick={next}>
      {at === STEPS.length - 1 ? 'Say hi' : 'Continue'}
    </Button>
  );

  return (
    // In the pane this stands inside the chat's own group, which would add its id to this one.
    <LayoutGroup id="bot-chat" inherit={false}>
      <div
        ref={root}
        role={inPane ? 'region' : 'dialog'}
        aria-modal={!inPane || undefined}
        aria-labelledby="bot-welcome-title"
        onKeyDown={onKeyDown}
        className="bot-welcome absolute inset-0"
        data-leaving={leaving || undefined}
        data-phone={phone || undefined}
      >
        <header
          data-electron-drag-region
          style={{ paddingLeft: inPane ? (leadPx ?? undefined) : WINDOW_CONTROLS_LEAD_PX }}
          className="window-strip relative z-10 flex items-center justify-between px-2"
        >
          {at > 0 && !phone ? (
            <Button
              variant="ghost"
              size="sm"
              icon={ArrowLeft}
              aria-label="Back"
              disabled={finishing}
              onClick={() => {
                go(at - 1);
              }}
            />
          ) : (
            <span />
          )}
          <WayOut
            inPane={inPane}
            finishing={finishing}
            onSkip={() => {
              void finish(false);
            }}
            onLeave={onLeave}
          />
        </header>
        <Progress at={at} />

        <WelcomeFace
          look={look}
          line={awake ? (answer ?? line) : null}
          lean={lean}
          layout={layout}
          arrives={inPane}
          onHome={leaving ? onLeft : undefined}
        />

        {awake && layout.phone && (
          <PhoneStage
            layout={layout}
            delay={wordsDelay}
            title={heading}
            speech={<WelcomeSpeech line={answer ?? line} />}
            scene={
              <AnimatePresence mode="wait">
                <motion.div key={step} {...CHANGE} className="scroll-fade-y-end">
                  {(step === 'team' || step === 'thinks') && crew}
                  {scene}
                </motion.div>
              </AnimatePresence>
            }
            action={action}
            onBack={
              at > 0
                ? () => {
                    go(at - 1);
                  }
                : undefined
            }
            busy={finishing}
          />
        )}
        {awake && !layout.phone && (
          <motion.div
            className="bot-welcome-stage"
            style={{ zoom: layout.scale }}
            initial={{ opacity: wordsDelay > 0 ? 0 : 1 }}
            animate={{ opacity: 1, transition: { duration: 0.3, delay: wordsDelay } }}
            exit={{ opacity: 0, transition: TRANSITION.close }}
          >
            <div className="bot-welcome-title" style={{ top: layout.titleTop }}>
              {heading}
            </div>
            <WelcomeSpeech line={answer ?? line} top={layout.speechTop} />
            <div className="bot-welcome-scene" style={{ top: layout.sceneTop }}>
              {crew}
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
              {action}
            </motion.div>
          </motion.div>
        )}
        {awake && at === 0 && !phone && !prefersReducedMotion() && (
          <div className="absolute bottom-3 right-3">
            <Button
              variant="ghost"
              size="sm"
              icon={Play}
              onClick={() => {
                coverWithWelcome('film');
              }}
            >
              Watch intro
            </Button>
          </div>
        )}
      </div>
    </LayoutGroup>
  );
}

/**
 * How you leave before the end. For later over the window, and straight into
 * the chat from its own pane, where you came to talk to it.
 */
function WayOut({
  inPane,
  finishing,
  onSkip,
  onLeave,
}: {
  inPane: boolean;
  finishing: boolean;
  onSkip: () => void;
  onLeave?: () => void;
}) {
  return (
    <Button
      variant="ghost"
      size="sm"
      className="touch-target"
      disabled={finishing}
      onClick={inPane ? onSkip : onLeave}
    >
      {inPane ? 'Skip setup' : 'Not now'}
    </Button>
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
    <SetupTitle ref={title} id="bot-welcome-title" tabIndex={-1} className="outline-none">
      {children}
      <span className="sr-only">{`Step ${String(at + 1)} of ${String(STEPS.length)}`}</span>
    </SetupTitle>
  );
}

/** Its name, edited where it reads. */
function NameInTitle({ name, onName }: { name: string; onName: (name: string) => void }) {
  return (
    <input
      value={name}
      maxLength={BOT_NAME_LIMIT}
      aria-label="Name"
      placeholder={BOT_DEFAULT_NAME}
      spellCheck={false}
      onChange={(event) => {
        onName(event.target.value);
      }}
      className="bot-welcome-name field-sizing-content"
      style={{ '--letters': Math.max(1, name.length) } as CSSProperties}
    />
  );
}

/** Where you are, a dot for each step. */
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
