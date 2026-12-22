import { useEffect, useRef, useState, type ReactNode } from 'react';
import { motion } from 'framer-motion';
import type { BotLook } from '@droidex/protocol';
import { EASE_SMOOTH_OUT, SPRING } from '../../../lib/motion';
import { Button } from '../../ui/Button';
import { Card } from '../../ui/Card';
import { Page, PageHeader } from '../../ui/Page';
import { SegmentedControl } from '../../ui/SegmentedControl';
import { BotAvatar } from '../BotAvatar';
import { reactBot } from '../botReactions';
import { ConnectionRow, type ConnectionState } from '../kit/OverviewCards';
import { START_POLICIES } from '../kit/DelegationCard';
import type { StartPolicy } from '../kit/contract';
import { AreaPicker, toggled } from './AreaPicker';
import { BOT_AREAS, appsFor } from './botAreas';
import { checkInPromise } from './botScript';
import { FACE_LAYOUT_ID } from './BotHeader';
import { BOT_ID, meetBot, type BotChatState, type BotSetupChoices } from './chatStore';
import { LookChooser, NameField } from './LookChooser';
import { APP_NAMES, CHECK_INS, INSTRUCTIONS_LIMIT, type BotApp } from './types';

const STAGE_ID = `${BOT_ID}-setup`;
const CONNECT_MS = 900;
const SPEAK_MS = 900;
const WAKE_MS = 700;

/** What the bot says about starting agents, once you choose. */
const POLICY_LINE: Record<StartPolicy, string> = {
  ask: "I'll show you every agent before I start it.",
  writers: "I'll start readers myself, and ask before anything edits.",
  always: "I'll start agents on my own and tell you what I did.",
};

/**
 * Meeting your bot: its face and name on one side, how it works for you on
 * the other. It answers every choice, and everything has a good default, so
 * Start chatting is always one press away.
 */
export function BotSetup({ chat }: { chat: BotChatState }) {
  const [draft, setDraft] = useState<BotSetupChoices>({
    name: chat.name,
    look: chat.look,
    areas: chat.areas,
    connected: chat.connected,
    checkIn: chat.checkIn,
    startPolicy: chat.startPolicy,
    instructions: chat.instructions,
  });
  const apps = appsFor(draft.areas);
  const [connecting, setConnecting] = useState<BotApp | null>(null);
  const [line, setLine] = useState<string | null>(null);
  const said = line ?? `Hi, I'm ${draft.name.trim() || '…'}. ${checkInPromise(draft.checkIn)}`;

  /** Every choice gets an answer from the bot, so you hear it take shape. */
  const choose = (patch: Partial<BotSetupChoices>, answer: string | null = null) => {
    setDraft((current) => ({ ...current, ...patch }));
    setLine(answer);
  };

  const connectTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(
    () => () => {
      clearTimeout(connectTimer.current);
    },
    [],
  );
  const connect = (app: BotApp) => {
    if (connecting) return;
    setConnecting(app);
    connectTimer.current = setTimeout(() => {
      setConnecting(null);
      setDraft((current) => ({ ...current, connected: [...current.connected, app] }));
      setLine(`${APP_NAMES[app]} is connected. I'll keep an eye on it.`);
      reactBot(STAGE_ID, { kind: 'hop' });
    }, CONNECT_MS);
  };
  const stateOf = (app: BotApp): ConnectionState => {
    if (draft.connected.includes(app)) return 'connected';
    return connecting === app ? 'connecting' : 'off';
  };

  return (
    <Page measure="wide">
      <PageHeader
        title="Meet your bot"
        description="It keeps your work moving and only brings you what needs you."
      />
      <div className="bot-columns items-stretch gap-5">
        <Card className="flex flex-col px-7 pb-5 pt-8">
          <div className="flex flex-col items-center">
            <Speech text={said} />
            <motion.div layoutId={FACE_LAYOUT_ID} transition={SPRING.panel}>
              <SpeakingFace text={said} look={draft.look} />
            </motion.div>
            <NameField
              name={draft.name}
              onName={(name) => {
                choose({ name });
              }}
            />
          </div>
          <div className="mt-7 flex flex-col gap-3">
            <LookChooser
              look={draft.look}
              onLook={(look, built) => {
                choose({ look }, 'Oh, I like this one.');
                if (!built) reactBot(STAGE_ID, { kind: 'nod' });
              }}
            />
          </div>
        </Card>
        <Card className="flex flex-col gap-7 px-7 py-7">
          <Setting title="Looks after">
            <AreaPicker
              value={draft.areas}
              onToggle={(id) => {
                const area = BOT_AREAS.find((other) => other.id === id);
                const areas = toggled(draft.areas, id);
                choose(
                  { areas },
                  areas.includes(id) ? (area?.line ?? null) : 'Okay, I will leave that to you.',
                );
              }}
            />
          </Setting>
          {apps.length > 0 && (
            <Setting title="Can use">
              <div className="-mx-5 -my-1.5">
                {apps.map((app) => (
                  <ConnectionRow
                    key={app}
                    app={app}
                    state={stateOf(app)}
                    onConnect={() => {
                      connect(app);
                    }}
                  />
                ))}
              </div>
            </Setting>
          )}
          <Setting title="Texts you">
            <SegmentedControl
              label="Texts you"
              size="md"
              fill
              options={CHECK_INS}
              value={draft.checkIn}
              onChange={(checkIn) => {
                choose({ checkIn });
              }}
            />
          </Setting>
          <Setting title="Starting agents">
            <SegmentedControl
              label="Starting agents"
              size="md"
              fill
              options={START_POLICIES}
              value={draft.startPolicy}
              onChange={(startPolicy) => {
                choose({ startPolicy }, POLICY_LINE[startPolicy]);
              }}
            />
          </Setting>
          <Setting title="Instructions">
            <textarea
              value={draft.instructions}
              rows={2}
              maxLength={INSTRUCTIONS_LIMIT}
              aria-label="Instructions"
              placeholder="Tell it how you like things done."
              onChange={(event) => {
                choose({ instructions: event.target.value }, 'Noted. I will stick to that.');
              }}
              className="field-sizing-content max-h-48 min-h-16 w-full resize-none rounded-md bg-field px-3 py-2.5 text-body-lg text-primary placeholder:text-muted focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus-ring"
            />
          </Setting>
          <Button
            variant="primary"
            size="lg"
            className="mt-auto"
            disabled={!draft.name.trim()}
            onClick={() => {
              meetBot({ ...draft, name: draft.name.trim() });
            }}
          >
            Start chatting
          </Button>
        </Card>
      </div>
    </Page>
  );
}

function Setting({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section aria-label={title}>
      <h2 className="pb-2.5 text-body text-secondary">{title}</h2>
      {children}
    </section>
  );
}

/** What the bot says back, over its head; a new line takes the old one's place. */
function Speech({ text }: { text: string }) {
  return (
    <div
      className="relative mb-14 flex min-h-14 w-full items-end justify-center"
      aria-live="polite"
    >
      <motion.div
        layout
        transition={SPRING.press}
        style={{ borderRadius: 16 }}
        className="relative max-w-72 bg-elevated px-4 py-2"
      >
        <motion.p
          key={text}
          layout="position"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          transition={{ duration: 0.18, ease: EASE_SMOOTH_OUT }}
          className="text-pretty text-center text-prose text-primary"
        >
          {text}
        </motion.p>
        <span
          aria-hidden="true"
          className="absolute -bottom-1 left-1/2 size-3 -translate-x-1/2 rotate-45 rounded-xs bg-elevated"
        />
      </motion.div>
    </div>
  );
}

/** The bot's face: it wakes as you arrive, its mouth moving for a moment each time it says something new. */
function SpeakingFace({ text, look }: { text: string; look: BotLook }) {
  const [talking, setTalking] = useState(false);
  const [awake, setAwake] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => {
      setAwake(true);
      reactBot(STAGE_ID, { kind: 'hop' });
    }, WAKE_MS);
    return () => {
      clearTimeout(timer);
    };
  }, []);
  useEffect(() => {
    if (!awake) return;
    setTalking(true);
    const timer = setTimeout(() => {
      setTalking(false);
    }, SPEAK_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [text, awake]);
  return (
    <BotAvatar
      look={look}
      mood={awake ? 'idle' : 'asleep'}
      size={112}
      botId={STAGE_ID}
      talking={talking}
      cutout="var(--surface)"
      interactive
    />
  );
}
