// The bot's brain until the real one lands: given where the conversation is
// and what just happened, the beats to play next. Pure, so the store can play
// it on timers and the tests can read it straight.

import type { BotMood, BotReaction } from '@droidex/protocol';
import {
  CHECK_INS,
  type ActivityEntry,
  type BotApp,
  type BotFile,
  type CheckIn,
  type ChecklistLine,
  type NewItem,
  type Tapback,
} from './types';

export interface MeetingFacts {
  stage: 'asleep' | 'meeting' | 'ready';
  /** The meeting question waiting for an answer. */
  step: 'look' | 'name' | 'github' | 'checkIn' | null;
  /** The next thing you type becomes the bot's name. */
  nameMode: boolean;
}

export type ScriptEvent =
  | { type: 'wake' }
  | { type: 'pick'; option: string }
  | { type: 'send'; text: string }
  | { type: 'character-saved' }
  | { type: 'character-kept' };

export type Beat =
  | { type: 'say'; item: NewItem }
  | { type: 'chips'; chips: string[] }
  | { type: 'pause'; ms: number }
  | { type: 'mood'; mood: BotMood; ms?: number }
  | { type: 'react'; reaction: BotReaction }
  | { type: 'activity'; entry: Omit<ActivityEntry, 'id' | 'at'> }
  | { type: 'file'; file: Omit<BotFile, 'id' | 'at'> }
  | { type: 'connect'; app: BotApp }
  | { type: 'open-character' }
  | { type: 'facts'; patch: Partial<MeetingFacts> }
  | { type: 'name'; name: string }
  | { type: 'check-in'; checkIn: CheckIn }
  /** The bot reacts to the last thing you texted. */
  | { type: 'tapback'; tapback: Tapback };

export const MEETING_START: MeetingFacts = { stage: 'asleep', step: null, nameMode: false };

export const CHIPS_AFTER_MEETING = [
  "What's running right now?",
  'Watch PR #658 for me',
  'Plan my day',
];

const NAME_LIMIT = 24;
/** How long the bot is busy before it follows up on something it is watching. */
const WATCH_MS = 6000;

/** How long the bot types before a message lands: longer for longer texts, never a long wait. */
export function typingMs(text: string): number {
  return Math.min(1600, 500 + 18 * text.length);
}

const say = (text: string): Beat => ({ type: 'say', item: { kind: 'text', from: 'bot', text } });

const ask = (prompt: string, options: string[], note?: string): Beat => ({
  type: 'say',
  item: { kind: 'choice', prompt, note, options, picked: null },
});

const QUESTIONS = {
  look: () =>
    ask(
      'First, do you like how I look?',
      ['Keep this look', 'Change it'],
      'You can change it any time.',
    ),
  name: () => ask('What should I go by?', ['Chief of Staff', 'Something else']),
  github: () =>
    ask(
      'Can I watch your GitHub pull requests?',
      ['Set up', 'Not now'],
      "I'll read them and tell you what needs you. I never merge without asking.",
    ),
  checkIn: () =>
    ask(
      'When should I text you?',
      CHECK_INS.map((option) => option.label),
    ),
};

const next = (step: MeetingFacts['step']): Beat => ({ type: 'facts', patch: { step } });

function finishMeeting(): Beat[] {
  return [
    say('One rule I always keep: I ask before I send, merge or delete anything.'),
    say('You can add your own rules in Instructions.'),
    { type: 'react', reaction: { kind: 'hop' } },
    { type: 'facts', patch: { stage: 'ready', step: null } },
    say("All set. What's first?"),
    { type: 'chips', chips: CHIPS_AFTER_MEETING },
  ];
}

function named(text: string): Beat[] {
  const name = text.trim().slice(0, NAME_LIMIT);
  if (!name) return [say('That came through empty. What should I go by?')];
  return [
    { type: 'tapback', tapback: '❤️' },
    { type: 'name', name },
    { type: 'facts', patch: { nameMode: false, step: 'github' } },
    say(`Got it, I'm ${name} now.`),
    QUESTIONS.github(),
  ];
}

function answer(facts: MeetingFacts, option: string): Beat[] {
  switch (facts.step) {
    case 'look':
      if (option === 'Keep this look')
        return [next('name'), say('Good, I like it too.'), QUESTIONS.name()];
      if (option === 'Change it') return [{ type: 'open-character' }];
      return [];
    case 'name':
      if (option === 'Chief of Staff') return [next('github'), QUESTIONS.github()];
      if (option === 'Something else') {
        return [{ type: 'facts', patch: { nameMode: true } }, say('Sure. Type it below.')];
      }
      return [];
    case 'github':
      if (option === 'Set up') {
        return [
          next('checkIn'),
          { type: 'connect', app: 'github' },
          { type: 'say', item: { kind: 'connection', app: 'github' } },
          {
            type: 'activity',
            entry: {
              title: 'Connected GitHub',
              detail: 'Watching pull requests',
              state: 'done',
              app: 'github',
            },
          },
          QUESTIONS.checkIn(),
        ];
      }
      if (option === 'Not now') {
        return [
          next('checkIn'),
          say('No problem. You can connect it any time in Customize.'),
          QUESTIONS.checkIn(),
        ];
      }
      return [];
    case 'checkIn': {
      const checkIn = CHECK_INS.find((choice) => choice.label === option);
      if (!checkIn) return [];
      return [next(null), { type: 'check-in', checkIn: checkIn.id }, ...finishMeeting()];
    }
    case null:
      return [];
  }
}

const checklist = (lines: ChecklistLine[]): Beat => ({
  type: 'say',
  item: { kind: 'checklist', lines },
});

const offerTheRest = (used: string): Beat => ({
  type: 'chips',
  chips: CHIPS_AFTER_MEETING.filter((chip) => chip !== used),
});

/** What the bot does with each suggestion it offers once you have met. */
const FLOWS: Partial<Record<string, () => Beat[]>> = {
  "What's running right now?": () => [
    say('Three things are moving:'),
    checklist([
      { label: 'PR #658', detail: 'checks running, 2 of 5 done', state: 'running' },
      { label: '1.7.17 notes', detail: 'waiting on your review', state: 'waiting' },
      { label: 'Sidecar timeout', detail: 'fixed in #655, quiet for 6h', state: 'done' },
    ]),
    {
      type: 'activity',
      entry: {
        title: 'Release notes for 1.7.17',
        detail: 'Waiting on your review',
        state: 'needs_you',
        app: 'github',
      },
    },
    ask('Want me to nudge the notes along?', ['Open them', 'Remind me at 4pm', 'Leave it']),
    offerTheRest("What's running right now?"),
  ],
  'Watch PR #658 for me': () => [
    { type: 'tapback', tapback: '👍' },
    say("On it. I'll tell you when the checks finish."),
    {
      type: 'activity',
      entry: {
        title: 'Watching PR #658',
        detail: 'Checks running',
        state: 'working',
        app: 'github',
      },
    },
    { type: 'mood', mood: 'working', ms: WATCH_MS },
    { type: 'pause', ms: WATCH_MS },
    say('#658 is green. All 5 checks passed and Sentry is quiet.'),
    {
      type: 'activity',
      entry: {
        title: 'PR #658 is green',
        detail: 'All 5 checks passed',
        state: 'done',
        app: 'github',
      },
    },
    ask('Want me to ask for a review?', ['Ask for a review', 'Not yet']),
    offerTheRest('Watch PR #658 for me'),
  ],
  'Plan my day': () => [
    say("Here's a plan. Tell me what to move."),
    checklist([
      { label: '9:30 Sentry triage', detail: 'done, nothing new', state: 'done' },
      { label: '10:00 Review #658', detail: 'checks should be done by then', state: 'waiting' },
      { label: '12:30 Ship 1.7.17', detail: 'after you approve the notes', state: 'waiting' },
      { label: '15:00 Bot panel polish', detail: 'two open issues in Linear', state: 'waiting' },
    ]),
    { type: 'say', item: { kind: 'file', name: "Today's plan", meta: 'Plan · 4 blocks' } },
    { type: 'file', file: { name: "Today's plan", meta: 'Plan · 4 blocks' } },
    {
      type: 'activity',
      entry: { title: 'Planned your day', detail: '4 blocks, first at 9:30', state: 'done' },
    },
    offerTheRest('Plan my day'),
  ],
};

/** What the bot says to an answer you pick after the first meeting. */
const ANSWERS: Partial<Record<string, () => Beat[]>> = {
  'Open them': () => [
    {
      type: 'say',
      item: { kind: 'file', name: '1.7.17 release notes.md', meta: 'Draft · 9 changes' },
    },
    { type: 'file', file: { name: '1.7.17 release notes.md', meta: 'Draft · 9 changes' } },
    say("I marked the two lines I'm unsure about."),
  ],
  'Remind me at 4pm': () => [say("Done. I'll text you at 4.")],
  'Leave it': () => [say("Okay. I'll keep an eye on it.")],
  'Ask for a review': () => [
    say("Asked. I'll tell you when someone picks it up."),
    {
      type: 'activity',
      entry: {
        title: 'Asked for a review on #658',
        detail: 'Waiting for a reviewer',
        state: 'working',
        app: 'github',
      },
    },
  ],
  'Not yet': () => [say('Okay, it can wait.')],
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
  ],
  'Change the notes first': () => [say("Sure. Tell me what to change and I'll redo them.")],
};

function reply(facts: MeetingFacts, text: string): Beat[] {
  if (facts.stage === 'asleep') return [];
  if (facts.stage === 'meeting') {
    if (facts.nameMode || facts.step === 'name') return named(text);
    return [say('Tap one of the answers above and we can keep going.')];
  }
  const key = text.trim();
  // Only the table's own flows: free text like "constructor" is not one.
  if (Object.hasOwn(FLOWS, key)) return FLOWS[key]?.() ?? [];
  return [
    say("I'm not wired up to a model yet. The team is building that part."),
    say('For now I can show you how I will look and work. Try one of these:'),
    { type: 'chips', chips: CHIPS_AFTER_MEETING },
  ];
}

export function respond(facts: MeetingFacts, event: ScriptEvent): Beat[] {
  switch (event.type) {
    case 'wake':
      if (facts.stage !== 'asleep') return [];
      return [
        { type: 'facts', patch: { stage: 'meeting', step: 'look' } },
        say("Hey! I'm your Chief of Staff."),
        say('I keep your day moving.'),
        say(
          "I hand work to chats and projects, keep an eye on what's running, and only bring you what needs you.",
        ),
        QUESTIONS.look(),
      ];
    case 'pick':
      if (facts.stage === 'meeting') return answer(facts, event.option);
      return ANSWERS[event.option]?.() ?? [];
    case 'send':
      return reply(facts, event.text);
    case 'character-saved':
      if (facts.stage === 'meeting' && facts.step === 'look') {
        return [next('name'), say('Much better.'), QUESTIONS.name()];
      }
      return facts.stage === 'ready' ? [say('Love the new look.')] : [];
    case 'character-kept':
      if (facts.stage === 'meeting' && facts.step === 'look') {
        return [next('name'), say('Fair. I like it too.'), QUESTIONS.name()];
      }
      return [];
  }
}
