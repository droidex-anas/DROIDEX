import { useEffect, useState } from 'react';
import type { Teammate } from '@droidex/protocol';
import { useOffer } from '../features/teammates/offer';
import { OfferCard, type OfferStep } from '../features/teammates/OfferCard';

const DAY_MS = 24 * 60 * 60 * 1000;
const NOW = Date.now();

const REVIEWER: Teammate = {
  id: 'sample-reviewer',
  name: 'Reviewer',
  look: {
    shape: 'orb',
    hue: 'teal',
    head: 'cat-ears',
    eyes: 'round',
    face: 'round-glasses',
    tilt: 0,
  },
  about: 'Reads your changes and tells you what would break.',
  hello:
    'Hi, I’m Reviewer. I read the whole change and the code around it, then tell you only what would really break. Tag me before you merge.',
  starters: ['Review my latest changes', 'Review every pull request I open from now on'],
  instructions: 'Review the change.',
  ai: { use: 'picked', harness: 'claude', model: 'claude-sonnet-5-6', effort: 'medium' },
  autonomy: 'high',
};

const CHATS = ['Move the session store', 'Check #902', 'Plan the sign-in page', 'Retry the bridge'];

/** All its steps, one after the other, with a stand-in for the bot's reading. */
export function TeammateOffer() {
  const offer = useOffer({
    teammate: REVIEWER,
    habits: [
      { text: 'Runs the tests before it answers', chats: ['0', '1', '2'] },
      { text: 'Bugs first, never style', chats: ['1'] },
      { text: 'Writes in German', chats: [] },
    ],
    questions: [
      {
        question: 'How long may an answer be?',
        options: [
          { label: 'A few lines', adds: 'Answer in a few lines.' },
          { label: 'As long as it needs', adds: 'Take the room you need.' },
        ],
        suggested: 'A few lines',
      },
    ],
  });
  const [step, setStep] = useState<OfferStep>('offer');
  useEffect(() => {
    if (step !== 'reading') return;
    const read = setTimeout(() => {
      setStep('ready');
    }, 2500);
    return () => {
      clearTimeout(read);
    };
  }, [step]);

  return (
    <OfferCard
      offer={offer}
      step={step}
      chats={CHATS.map((title, index) => ({
        id: String(index),
        title,
        at: NOW - (index + 1) * DAY_MS,
      }))}
      addLabel="Add Reviewer"
      declinedNote="I won’t bring it up for a month."
      onAsk={() => undefined}
      onAnswer={(answer) => {
        setStep(
          ({ setUp: 'reading', stop: 'offer', notNow: 'declined', undo: 'ready' } as const)[answer],
        );
      }}
      onAdd={() => {
        setStep('added');
        return Promise.resolve();
      }}
      onOpen={() => {
        setStep('offer');
      }}
    />
  );
}
