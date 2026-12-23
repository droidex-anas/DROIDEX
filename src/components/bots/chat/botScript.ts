// The bot's brain until the real one lands: given what just
// happened, the beats to play next. Pure, so the store can play
// it on timers and the tests can read it straight.

import type { BotMood, BotReaction } from '@droidex/protocol';
import type { BotAgent } from '../kit/botAgents';
import type { ActivityEntry, BotFile, ChatItem, NewItem, Tapback } from './types';
import { STORIES, afterMerge, startStory } from './stories';
import { AFTER_HAND_BACK, BROWSE_CHIP, TRY_SIGNUP, next, say } from './workFlows';

export type ScriptEvent =
  | { type: 'pick'; option: string }
  | { type: 'send'; text: string; team: readonly BotAgent[] }
  | { type: 'new-look' }
  | { type: 'all-stopped' }
  | { type: 'merging'; pr: number }
  | { type: 'handed-back' };

export type Beat =
  | { type: 'say'; item: NewItem }
  | { type: 'chips'; chips: string[] }
  | { type: 'pause'; ms: number }
  | { type: 'mood'; mood: BotMood; ms?: number }
  | { type: 'react'; reaction: BotReaction }
  | { type: 'activity'; entry: Omit<ActivityEntry, 'id' | 'at'> }
  | { type: 'file'; file: Omit<BotFile, 'id' | 'at'> }
  /** Live work moves on: the latest item of this kind changes where it stands. */
  | { type: 'change'; kind: ChatItem['kind']; update: (item: ChatItem) => ChatItem }
  /** The bot reacts to the last thing you texted. */
  | { type: 'tapback'; tapback: Tapback };

export const CHIPS = [...STORIES.map(({ ask }) => ask), BROWSE_CHIP, 'What else can you do?'];

/** How long the bot is busy before it follows up on something it is watching. */
const WATCH_MS = 6000;

/** How long the bot types before a message lands: longer for longer texts, never a long wait. */
export function typingMs(text: string): number {
  return Math.min(1600, 500 + 18 * text.length);
}

type Flow = (team: readonly BotAgent[]) => Beat[];

/** What the bot does with each prompt it offers. Every one ends by offering what fits next. */
const FLOWS: Partial<Record<string, Flow>> = {
  ...Object.fromEntries(
    STORIES.flatMap((story): [string, Flow][] => [
      [story.ask, (team) => startStory(story, team)],
      ...story.doubts.map(({ ask, answer }, index): [string, Flow] => [
        ask,
        () => [say(answer), next(story.doubts[(index + 1) % story.doubts.length].ask)],
      ]),
    ]),
  ),
  [BROWSE_CHIP]: () => TRY_SIGNUP,
  'What else can you do?': () => [
    say('Mostly code. Tell me what you want, and I’ll split it between your agents.'),
    say('Then I follow the pull request. If a check fails, it goes back to whoever wrote it.'),
    next('What do you need me for?', ...CHIPS),
  ],
  'What do you need me for?': () => [
    say('The big decisions. I don’t merge, deploy, publish or spend anything without you.'),
    next(...CHIPS),
  ],
  'Does it fit on a phone?': () => [
    say('It does. I tried it at phone width and the button stays on the page.'),
    next(...CHIPS),
  ],
  'Make them shorter': () => [say('Done. Nine lines are now four.'), next(...CHIPS)],
};

/** What the bot says to an answer you pick. */
const ANSWERS: Partial<Record<string, () => Beat[]>> = {
  'Not yet': () => [say('Okay, it can wait.'), next(...CHIPS)],
  'Yes, publish it': () => [
    say('Publishing 1.7.17. I’ll text you when it’s live.'),
    { type: 'mood', mood: 'working', ms: WATCH_MS },
    { type: 'pause', ms: WATCH_MS },
    say('1.7.17 is live on macOS and Windows.'),
    {
      type: 'activity',
      entry: {
        title: 'Published 1.7.17',
        detail: 'macOS and Windows',
        state: 'done',
        app: 'github',
      },
    },
    next(...CHIPS),
  ],
  'Change the notes first': () => [
    say('Sure. Tell me what to change and I’ll redo them.'),
    next('Make them shorter'),
  ],
};

function reply(text: string, team: readonly BotAgent[]): Beat[] {
  const key = text.trim();
  // Only the table's own flows: free text like "constructor" is not one.
  if (Object.hasOwn(FLOWS, key)) return FLOWS[key]?.(team) ?? [];
  return [
    say('I can’t do that one yet. This is a preview, so I only know a few things by heart.'),
    say('Try one of these and I’ll show you how I work:'),
    next(...CHIPS),
  ];
}

export function respond(event: ScriptEvent): Beat[] {
  switch (event.type) {
    case 'pick':
      return Object.hasOwn(ANSWERS, event.option) ? (ANSWERS[event.option]?.() ?? []) : [];
    case 'send':
      return reply(event.text, event.team);
    case 'new-look':
      return [say('Oh, I like this one.')];
    case 'all-stopped':
      return [say('Stopped. Nothing was changed.'), next(...CHIPS)];
    case 'merging':
      return afterMerge(event.pr);
    case 'handed-back':
      return AFTER_HAND_BACK;
  }
}
