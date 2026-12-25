import { useEffect } from 'react';
import type { BotLook } from '@droidex/protocol';
import { Film } from '../../ui/Film';
import { BotAvatar } from '../BotAvatar';
import { reactBot } from '../botReactions';
import { CURATED_LOOKS } from '../chat/curatedLooks';
import { OWN_LOOK } from '../ownLook';
import { SpeechTail } from './SpeechTail';
import { useSpeaking } from './WelcomeFace';

const ID = 'bot-portrait';
const SIZE = 168;
const HOLD_MS = 2_400;

type Beat = 'hello' | 'bug' | 'tests' | 'merge' | 'meeting';

/** A few of its shapes and hues, and what each of them might text you. */
const PORTRAITS: Record<Beat, { line: string; look: BotLook }> = {
  hello: { line: 'Hi, I’m Bot.', look: OWN_LOOK },
  bug: { line: 'Found the bug.', look: CURATED_LOOKS[1] },
  tests: { line: 'All tests are green.', look: CURATED_LOOKS[2] },
  merge: { line: 'Okay to merge?', look: CURATED_LOOKS[4] },
  meeting: { line: 'Stand-up in ten minutes.', look: CURATED_LOOKS[5] },
};
const BEATS = (Object.keys(PORTRAITS) as Beat[]).map((beat) => [beat, HOLD_MS] as const);

/** The bot, sitting for its portrait. It never leaves its spot while its look changes. */
export function BotPortraits() {
  return (
    <Film<Beat> beats={BEATS} still="merge">
      {(beat) => <Portrait {...PORTRAITS[beat]} />}
    </Film>
  );
}

function Portrait({ line, look }: { line: string; look: BotLook }) {
  const talking = useSpeaking(line);
  useEffect(() => {
    reactBot(ID, { kind: 'hop' });
  }, [line]);
  return (
    <div className="flex h-full flex-col items-center justify-between pb-8 pt-10">
      <p className="bot-portrait-line text-prose">
        {line}
        <SpeechTail className="bot-welcome-tail" />
      </p>
      <BotAvatar look={look} mood="idle" size={SIZE} botId={ID} talking={talking} />
    </div>
  );
}
