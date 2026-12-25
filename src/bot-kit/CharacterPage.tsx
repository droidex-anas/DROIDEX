import { useRef, useState, type ReactNode } from 'react';
import type { BotLook, BotMood, BotSnapshot } from '@droidex/protocol';
import { BotAvatar } from '../components/bots/BotAvatar';
import { BotGlyph } from '../components/bots/BotGlyph';
import { reactBot } from '../components/bots/botReactions';
import { accentOf, appearanceOf, lookOf, nameOf } from '../components/bots/botView';
import { attempt } from '../components/bots/chat/act';
import { CURATED_LOOKS } from '../components/bots/chat/curatedLooks';
import { LookChooser, NameField } from '../components/bots/chat/LookChooser';
import { HarnessMark } from '../components/bots/kit/BotCard';
import { BOT_AGENTS } from '../components/bots/kit/botAgents';
import { MoodMark } from '../components/bots/kit/MoodMark';
import { STATUS, StatusIcon, type BotStatus } from '../components/bots/kit/status';
import { MOOD_LABEL } from '../components/bots/moodLabels';
import { bot } from '../features/bot/bot';
import { PROVIDER_LABELS } from '../features/providers/providerIdentity';
import { Section, Specimen } from './Specimen';

const MOODS = Object.keys(MOOD_LABEL) as BotMood[];
const STATUSES = Object.keys(STATUS) as BotStatus[];
const SIZES = [24, 28, 44, 64, 96];

export function CharacterPage({ snapshot }: { snapshot: BotSnapshot }) {
  const look = lookOf(snapshot);
  return (
    <>
      <Section title="Moods" description="The face always says what it is doing. Press one.">
        <Specimen name="BotAvatar" from="bots/BotAvatar.tsx" wide>
          <ul className="bot-columns-xs gap-x-3 gap-y-6 pt-4">
            {MOODS.map((mood, index) => (
              <li key={mood} className="flex flex-col items-center gap-2">
                <button
                  type="button"
                  aria-label={MOOD_LABEL[mood]}
                  onClick={() => {
                    reactBot(`kit-${mood}`, { kind: 'hop' });
                  }}
                  className="rounded-full"
                >
                  <BotAvatar
                    look={CURATED_LOOKS[index % CURATED_LOOKS.length]}
                    mood={mood}
                    size={64}
                    botId={`kit-${mood}`}
                    interactive
                  />
                </button>
                <span className="text-body text-secondary">{MOOD_LABEL[mood]}</span>
              </li>
            ))}
          </ul>
        </Specimen>
        <Specimen name="BotAvatar" from="24 sidebar, 28 chat, 44 top of the chat, 64 and up">
          <div className="flex items-end gap-6 pt-6">
            {SIZES.map((size) => (
              <BotAvatar key={size} look={look} mood="idle" size={size} />
            ))}
          </div>
        </Specimen>
      </Section>
      <Section title="Marks" description="A state at a glance, without a word.">
        <Specimen name="MoodMark" from="bots/kit/MoodMark.tsx">
          <ul className="flex flex-wrap gap-x-6 gap-y-3">
            {MOODS.filter((mood) => mood !== 'idle' && mood !== 'asleep').map((mood) => (
              <Named key={mood} name={MOOD_LABEL[mood]}>
                <MoodMark mood={mood} />
              </Named>
            ))}
          </ul>
        </Specimen>
        <Specimen name="StatusIcon" from="bots/kit/status.tsx">
          <ul className="flex flex-wrap gap-x-6 gap-y-3">
            {STATUSES.map((status) => (
              <Named key={status} name={STATUS[status].label}>
                <StatusIcon status={status} labelled />
              </Named>
            ))}
          </ul>
        </Specimen>
        <Specimen name="HarnessMark" from="bots/kit/BotCard.tsx">
          <ul className="flex flex-wrap gap-x-6 gap-y-3">
            {BOT_AGENTS.map((provider) => (
              <Named key={provider} name={PROVIDER_LABELS[provider]}>
                <HarnessMark provider={provider} />
              </Named>
            ))}
          </ul>
        </Specimen>
        <Specimen name="BotGlyph" from="bots/BotGlyph.tsx">
          <ul className="flex flex-wrap gap-4">
            {CURATED_LOOKS.slice(0, 6).map((one) => (
              <li key={`${one.shape}-${one.hue}`} className="flex text-secondary">
                <BotGlyph look={one} />
              </li>
            ))}
          </ul>
        </Specimen>
      </Section>
      <Section title="Making it yours" description="Changes here change the Bot in this whole kit.">
        <Specimen name="LookChooser" from="bots/chat/LookChooser.tsx" wide>
          <Looks snapshot={snapshot} />
        </Specimen>
      </Section>
    </>
  );
}

function Named({ name, children }: { name: string; children: ReactNode }) {
  return (
    <li className="flex items-center gap-2 text-body text-secondary">
      {children}
      {name}
    </li>
  );
}

function Looks({ snapshot }: { snapshot: BotSnapshot }) {
  const build = useRef<HTMLButtonElement>(null);
  const [yours, setYours] = useState<BotLook[]>([]);
  const look = lookOf(snapshot);
  const save = (changes: { name?: string | null; appearance?: string }) => {
    void attempt(bot.updateProfile({ expectedRevision: 0, changes }));
  };
  return (
    <div className="mx-auto max-w-xl">
      <div className="flex flex-col items-center pb-6">
        <BotAvatar look={look} mood="idle" size={96} interactive />
        <NameField
          name={nameOf(snapshot)}
          onName={(name) => {
            save({ name: name || null });
          }}
        />
      </div>
      <LookChooser
        look={look}
        yours={yours}
        buildRef={build}
        onLook={(next, built) => {
          if (built) setYours([next]);
          save({ appearance: appearanceOf(next, accentOf(snapshot)) });
        }}
      />
    </div>
  );
}
