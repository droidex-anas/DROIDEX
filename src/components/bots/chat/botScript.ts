// The bot's brain until the real one lands: given what just
// happened, the beats to play next. Pure, so the store can play
// it on timers and the tests can read it straight.

import type { BotMood, BotReaction } from '@droidex/protocol';
import type { DelegationJob, StartPolicy } from '../kit/contract';
import type { StatusLine } from '../kit/WorkCards';
import {
  CHECK_INS,
  type ActivityEntry,
  type BotApp,
  type BotFile,
  type ChatItem,
  type CheckIn,
  type NewItem,
  type Tapback,
} from './types';
import {
  AFTER_HAND_BACK,
  AFTER_MERGE,
  BROWSE_CHIP,
  FIX_CHIP,
  SUGGESTED,
  TRY_SIGNUP,
  agentsWork,
  change,
  next,
  planFix,
  say,
} from './workFlows';

export type ScriptEvent =
  | { type: 'met'; name: string; checkIn: CheckIn }
  | { type: 'pick'; option: string }
  | { type: 'send'; text: string; policy: StartPolicy }
  | { type: 'new-look' }
  | { type: 'plan-started'; jobs: DelegationJob[] }
  | { type: 'plan-declined' }
  | { type: 'all-stopped' }
  | { type: 'merging' }
  | { type: 'handed-back' };

export type Beat =
  | { type: 'say'; item: NewItem }
  | { type: 'chips'; chips: string[] }
  | { type: 'pause'; ms: number }
  | { type: 'mood'; mood: BotMood; ms?: number }
  | { type: 'react'; reaction: BotReaction }
  | { type: 'activity'; entry: Omit<ActivityEntry, 'id' | 'at'> }
  | { type: 'file'; file: Omit<BotFile, 'id' | 'at'> }
  | { type: 'connect'; app: BotApp }
  /** Live work moves on: the latest item of this kind changes where it stands. */
  | { type: 'change'; kind: ChatItem['kind']; update: (item: ChatItem) => ChatItem }
  /** The bot reacts to the last thing you texted. */
  | { type: 'tapback'; tapback: Tapback };

export const CHIPS = [FIX_CHIP, BROWSE_CHIP, "What's running right now?", 'Plan my day'];

/** How long the bot is busy before it follows up on something it is watching. */
const WATCH_MS = 6000;

/** How long the bot types before a message lands: longer for longer texts, never a long wait. */
export function typingMs(text: string): number {
  return Math.min(1600, 500 + 18 * text.length);
}

const ask = (prompt: string, options: string[]): Beat => ({
  type: 'say',
  item: { kind: 'choice', prompt, options, picked: null },
});

const checklist = (title: string, lines: StatusLine[]): Beat => ({
  type: 'say',
  item: { kind: 'checklist', title, lines },
});

/** The latest list changes where it stands, so a plan you move shows the move. */
const changeList = (update: (lines: StatusLine[]) => StatusLine[]): Beat =>
  change('checklist', (item) => ({ ...item, lines: update(item.lines) }));

/** What the bot does with each prompt it offers. Every one ends by offering what fits next. */
const FLOWS: Partial<Record<string, (policy: StartPolicy) => Beat[]>> = {
  [FIX_CHIP]: (policy) => planFix(policy),
  [BROWSE_CHIP]: () => TRY_SIGNUP,
  "What's running right now?": () => [
    say('Three things are moving. One is waiting on you.'),
    checklist('Right now', [
      { label: 'Checks on #658', note: '2 of 5', status: 'running' },
      { label: 'Notes for 1.7.17', note: 'Needs you', status: 'needs-you' },
      { label: 'Sidecar timeout', note: 'Fixed in #655', status: 'done' },
    ]),
    {
      type: 'activity',
      entry: {
        title: 'Release notes for 1.7.17',
        detail: 'Waiting on your review',
        state: 'needs-you',
        app: 'github',
      },
    },
    ask('Want me to nudge the notes along?', ['Open them', 'Remind me at 4pm', 'Leave it']),
    next(...CHIPS),
  ],
  'Plan my day': () => [
    say("Here's a plan. Tell me what to move."),
    checklist('Today', [
      { label: 'Sentry triage', note: '9:30', status: 'done' },
      { label: 'Review #658', note: '10:00', status: 'waiting' },
      { label: 'Ship 1.7.17', note: '12:30', status: 'waiting' },
      { label: 'Bot panel polish', note: '15:00', status: 'waiting' },
    ]),
    { type: 'say', item: { kind: 'file', name: "Today's plan", meta: 'Plan · 4 blocks' } },
    { type: 'file', file: { name: "Today's plan", meta: 'Plan · 4 blocks' } },
    {
      type: 'activity',
      entry: { title: 'Planned your day', detail: '4 blocks, first at 9:30', state: 'done' },
    },
    next('Move the review to 11', 'Keep my afternoon free', FIX_CHIP),
  ],
  'Move the review to 11': () => [
    changeList((lines) =>
      lines.map((line) => (line.label === 'Review #658' ? { ...line, note: '11:00' } : line)),
    ),
    say('Done. The review is at 11 now.'),
    next('Keep my afternoon free', FIX_CHIP, BROWSE_CHIP),
  ],
  'Keep my afternoon free': () => [
    changeList((lines) => lines.filter((line) => line.label !== 'Bot panel polish')),
    say('Done. I moved the bot panel polish to tomorrow.'),
    next('Move the review to 11', FIX_CHIP, BROWSE_CHIP),
  ],
  'Why two agents?': () => [
    say('The first only reads, so nothing changes while it looks for the cause.'),
    say('The second fixes it with what the first one found.'),
    next('What if it breaks something?'),
  ],
  'What if it breaks something?': () => [
    say('It works on its own branch. Nothing reaches main until you merge it.'),
    next('Why two agents?'),
  ],
  'What changed in #911?': () => [
    say('Two files. The test now expects tokens to last 30 minutes, and t is called token.'),
    next('Is it safe to merge?'),
  ],
  'Is it safe to merge?': () => [
    say('I think so. All four checks pass, and only the tests changed.'),
    next('What changed in #911?'),
  ],
  'Watch it overnight': () => [
    say("I will. You'll only hear from me if they fail again."),
    next(BROWSE_CHIP, 'Plan my day'),
  ],
  'Does it fit on a phone?': () => [
    say('It does. I tried it at phone width and the button stays on the page.'),
    next(FIX_CHIP, 'Plan my day'),
  ],
  'Make them shorter': () => [say('Done. Nine lines are now four.'), next(...CHIPS)],
};

/** What the bot says to an answer you pick. */
const ANSWERS: Partial<Record<string, () => Beat[]>> = {
  'Open them': () => [
    {
      type: 'say',
      item: { kind: 'file', name: '1.7.17 release notes.md', meta: 'Draft · 9 changes' },
    },
    { type: 'file', file: { name: '1.7.17 release notes.md', meta: 'Draft · 9 changes' } },
    say("I marked the two lines I'm unsure about."),
    next('Make them shorter', 'Plan my day'),
  ],
  'Remind me at 4pm': () => [say("Done. I'll text you at 4."), next(...CHIPS)],
  'Leave it': () => [say("Okay. I'll keep an eye on it."), next(...CHIPS)],
  'Not yet': () => [say('Okay, it can wait.'), next(...CHIPS)],
  'Yes, publish it': () => [
    say("Publishing 1.7.17. I'll text you when it's live."),
    { type: 'mood', mood: 'working', ms: WATCH_MS },
    { type: 'pause', ms: WATCH_MS },
    say('1.7.17 is live. Crash-free sessions are steady at 99.6%.'),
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
    say("Sure. Tell me what to change and I'll redo them."),
    next('Make them shorter'),
  ],
};

function reply(text: string, policy: StartPolicy): Beat[] {
  const key = text.trim();
  // Only the table's own flows: free text like "constructor" is not one.
  if (Object.hasOwn(FLOWS, key)) return FLOWS[key]?.(policy) ?? [];
  return [
    say("I'm not wired up to a model yet. The team is building that part."),
    say('For now I can show you how I will look and work. Try one of these:'),
    next(...CHIPS),
  ];
}

export function respond(event: ScriptEvent): Beat[] {
  switch (event.type) {
    case 'met':
      return [
        say(`Hey, I'm ${event.name}. ${checkInPromise(event.checkIn)}`),
        say('I had a look around. Two things are worth doing now:'),
        { type: 'say', item: { kind: 'suggestions', suggestions: SUGGESTED } },
        next(...CHIPS.slice(2)),
      ];
    case 'pick':
      return Object.hasOwn(ANSWERS, event.option) ? (ANSWERS[event.option]?.() ?? []) : [];
    case 'send':
      return reply(event.text, event.policy);
    case 'new-look':
      return [say('Love the new look.')];
    case 'plan-started':
      return agentsWork(event.jobs);
    case 'plan-declined':
      return [say("Okay, I won't start anything."), next(...CHIPS)];
    case 'all-stopped':
      return [say('Stopped. Nothing was changed.'), next(...CHIPS)];
    case 'merging':
      return AFTER_MERGE;
    case 'handed-back':
      return AFTER_HAND_BACK;
  }
}

/** What the bot promises about texting you, in its own words. */
export function checkInPromise(checkIn: CheckIn): string {
  return `I'll text you ${CHECK_INS.find((option) => option.value === checkIn)?.phrase ?? ''}.`;
}
