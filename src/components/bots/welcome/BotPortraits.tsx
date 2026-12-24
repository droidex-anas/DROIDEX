import { useEffect, useState } from 'react';
import { CirclePause, CirclePlay } from '@droidex/icons';
import { prefersReducedMotion } from '../../../lib/motion';
import { Button } from '../../ui/Button';
import { BotAvatar } from '../BotAvatar';
import { reactBot } from '../botReactions';
import { CURATED_LOOKS } from '../chat/curatedLooks';
import { SpeechTail } from './SpeechTail';
import { useSpeaking } from './WelcomeFace';

const ID = 'bot-portrait';
const SIZE = 236;
const HOLD_MS = 2400;

/** One of every shape and hue, and what each of them might text you. */
const LINES = [
  'Hi, I’m Bot.',
  'Found the bug.',
  'All tests are green.',
  'Shh. Still reviewing.',
  'Okay to merge?',
  'Stand-up in ten minutes.',
];

/**
 * The bot, sitting for its portrait. It never leaves its spot while its look and
 * everything around it change.
 */
export function BotPortraits() {
  const [at, setAt] = useState(0);
  const [still] = useState(prefersReducedMotion);
  const [paused, setPaused] = useState(still);
  const talking = useSpeaking(LINES[at]);

  useEffect(() => {
    if (paused) return;
    const timer = setTimeout(() => {
      setAt((at + 1) % LINES.length);
      reactBot(ID, { kind: 'hop' });
    }, HOLD_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [at, paused]);

  return (
    <div className="bot-portrait" data-paused={paused || undefined}>
      <p aria-hidden="true" className="bot-portrait-line text-prose">
        {LINES[at]}
        <SpeechTail className="bot-welcome-tail" />
      </p>
      <BotAvatar look={CURATED_LOOKS[at]} mood="idle" size={SIZE} botId={ID} talking={talking} />
      {!still && (
        <div className="absolute bottom-3 right-3">
          <Button
            size="sm"
            icon={paused ? CirclePlay : CirclePause}
            aria-label={paused ? 'Play' : 'Pause'}
            onClick={() => {
              setPaused(!paused);
            }}
          />
        </div>
      )}
    </div>
  );
}
