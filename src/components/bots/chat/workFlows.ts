// The two pieces of real-looking work the scripted bot can do, start to
// finish: handing a fix to agents, and trying a page in its browser. Each
// stops where it needs you and goes on from your answer.

import type { BotBrowser, BotChild, DelegationJob, StartPolicy } from '../kit/contract';
import type { TaskSuggestion } from '../kit/SuggestionsCard';
import { modelName } from './agentOptions';
import type { SamplePageState } from './SamplePage';
import type { Beat } from './botScript';
import type { ChatItem, ItemOf, NewItem } from './types';

export const FIX_CHIP = 'Fix the flaky login tests';
export const BROWSE_CHIP = 'Try the new signup page';

/** What the bot noticed on its own, most pressing first. */
export const SUGGESTED: TaskSuggestion[] = [
  { id: 'fix', text: FIX_CHIP, reason: 'Failed in 6 of the last 40 runs', app: 'github' },
  { id: 'browse', text: BROWSE_CHIP, reason: 'Changed in #902 and not tried yet', app: 'vercel' },
];

export const say = (text: string): Beat => ({
  type: 'say',
  item: { kind: 'text', from: 'bot', text },
});
/** What you might say next, offered above the composer once the bot is done talking. */
export const next = (...chips: string[]): Beat => ({ type: 'chips', chips });
const show = (item: NewItem): Beat => ({ type: 'say', item });
const pause = (ms: number): Beat => ({ type: 'pause', ms });

/** Updates the latest item of a kind where it stands, the way live work moves on. */
export function change<K extends ChatItem['kind']>(
  kind: K,
  update: (item: ItemOf<K>) => ItemOf<K>,
): Beat {
  return { type: 'change', kind, update: (item) => update(item as ItemOf<K>) };
}

export const JOBS: DelegationJob[] = [
  {
    id: 'find',
    title: 'Find why they fail',
    why: 'Reading 40 runs is quick work, so a light model is enough. It only reads.',
    role: 'reader',
    provider: 'claude',
    modelId: 'sonnet',
    effort: 'medium',
    autonomy: 'off',
    included: true,
  },
  {
    id: 'fix',
    title: 'Fix the token clock',
    why: 'Timing bugs hide well. I picked high reasoning so it checks every caller first.',
    role: 'writer',
    provider: 'codex',
    modelId: 'sol',
    effort: 'high',
    autonomy: 'low',
    included: true,
  },
];

const NOW: Partial<Record<string, string[]>> = {
  find: ['Reading the last 40 runs', 'Comparing the failures'],
  fix: ['Reading auth.test.ts', 'Running 48 tests'],
};

export const asChild = (job: DelegationJob): BotChild => ({
  chat: job.id,
  role: job.role,
  provider: job.provider,
  modelName: modelName(job.modelId),
  reasoningEffort: job.effort,
  state: 'starting',
  title: job.title,
});

/** Moves every agent you haven't stopped to its next step. */
const agentsNow = (step: number): Beat =>
  change('team', (item) => ({
    ...item,
    agents: item.agents.map((agent) =>
      agent.state === 'stopped'
        ? agent
        : { ...agent, state: 'running', now: NOW[agent.chat]?.[step] },
    ),
  }));

const agentDone = (id?: string): Beat =>
  change('team', (item) => ({
    ...item,
    agents: item.agents.map((agent) =>
      agent.state === 'stopped' || (id && agent.chat !== id) ? agent : { ...agent, state: 'idle' },
    ),
  }));

export function planFix(policy: StartPolicy): Beat[] {
  if (policy === 'always') {
    return [
      say('On it. Two agents can sort this out.'),
      show({ kind: 'team', agents: JOBS.map(asChild) }),
      ...agentsWork(JOBS),
    ];
  }
  return [
    { type: 'tapback', tapback: '👍' },
    say("Two agents can sort this out. Here's how I'd set them up:"),
    show({ kind: 'plan', jobs: JOBS, state: 'open' }),
    { type: 'mood', mood: 'needs_you' },
    next('Why two agents?', 'What if it breaks something?'),
  ];
}

export function agentsWork(jobs: DelegationJob[]): Beat[] {
  return [
    { type: 'mood', mood: 'working' },
    pause(900),
    agentsNow(0),
    pause(2600),
    agentsNow(1),
    pause(1600),
    agentDone('find'),
    show({
      kind: 'talk',
      provider: jobs.at(-1)?.provider ?? 'codex',
      task: jobs.at(-1)?.title ?? '',
      turns: [
        {
          id: 'ask',
          from: 'agent',
          text: 'The test expects tokens to last an hour. The docs say 30 minutes. Which one is right?',
        },
        { id: 'answer', from: 'bot', text: '30 minutes. You changed it last week in #884.' },
      ],
    }),
    pause(2400),
    agentDone(),
    show({
      kind: 'pull-request',
      pr: {
        number: 911,
        title: 'Fix the token clock',
        base: 'main',
        state: 'open',
        checks: ['Typecheck', 'Unit tests', 'macOS build', 'Windows build'].map((name) => ({
          name,
          state: 'pending',
        })),
      },
      fixes: [],
      merging: false,
    }),
    ...[1, 2, 3].flatMap((passed) => [pause(1100), checksPassed(passed)]),
    change('pull-request', (item) => ({
      ...item,
      fixes: [{ text: 'Rename t to token', by: 'Codex' }],
    })),
    pause(1100),
    checksPassed(4),
    { type: 'mood', mood: 'needs_you' },
    say("CI is green on #911. It's ready for your merge."),
    next('What changed in #911?', 'Is it safe to merge?'),
  ];
}

const checksPassed = (count: number): Beat =>
  change('pull-request', (item) => ({
    ...item,
    pr: {
      ...item.pr,
      checks: item.pr.checks.map((check, index) =>
        index < count ? { ...check, state: 'passed' } : check,
      ),
    },
  }));

export const AFTER_MERGE: Beat[] = [
  pause(1300),
  change('pull-request', (item) => ({
    ...item,
    merging: false,
    pr: { ...item.pr, state: 'merged' },
  })),
  { type: 'mood', mood: 'done', ms: 5000 },
  { type: 'react', reaction: { kind: 'hop' } },
  {
    type: 'activity',
    entry: {
      title: 'Fixed the flaky login tests',
      detail: 'Merged as #911',
      state: 'done',
      app: 'github',
    },
  },
  say('Merged. 50 runs since, no failures.'),
  show({ kind: 'memory', text: 'Login tokens last 30 minutes, not an hour.', saved: false }),
  next('Watch it overnight', BROWSE_CHIP, 'Plan my day'),
];

/** One step in the browser: what it does, how it feels about it, where it points, what shows. */
function browse(
  step: string,
  mood: BotBrowser['mood'],
  cursor: BotBrowser['cursor'],
  page?: SamplePageState,
): Beat[] {
  return [
    change('browser', (item) => ({
      ...item,
      browser: { ...item.browser, steps: [...item.browser.steps, step], mood, cursor },
      page: page ?? item.page,
    })),
    { type: 'mood', mood },
  ];
}

const showPage = (page: SamplePageState): Beat => change('browser', (item) => ({ ...item, page }));

// Places on the sample page, as shares of it.
const EMAIL = { x: 42, y: 42 };
const PASSWORD = { x: 42, y: 58 };
const CUT_OFF_BUTTON = { x: 92, y: 75 };
const BUTTON = { x: 52, y: 75 };

const FORM: SamplePageState = { at: 'form', fixed: false };
const FILLED: SamplePageState = { at: 'filled', fixed: false };
const FIXED: SamplePageState = { at: 'filled', fixed: true };

export const TRY_SIGNUP: Beat[] = [
  say("I'll sign up like a new person would. You can watch, or take over any time."),
  show({
    kind: 'browser',
    browser: {
      url: 'https://preview.fernway.test/signup',
      mood: 'thinking',
      steps: ['Opening the page'],
      cursor: null,
      control: 'bot',
    },
    page: { at: 'loading', fixed: false },
  }),
  { type: 'mood', mood: 'thinking' },
  pause(1500),
  showPage(FORM),
  pause(700),
  ...browse('Filling in a test account', 'working', EMAIL),
  pause(1100),
  ...browse('Choosing a password', 'working', PASSWORD, FILLED),
  pause(1400),
  ...browse('The button runs off the page', 'stuck', CUT_OFF_BUTTON),
  pause(2600),
  ...browse('Fixing the button', 'working', CUT_OFF_BUTTON),
  pause(2400),
  ...browse('Creating the account', 'working', BUTTON, FIXED),
  pause(1500),
  ...browse('It wants the code from your email', 'needs_you', null, { at: 'code', fixed: true }),
  say('I need you for one step: the code went to your email.'),
];

/** You typed the code and handed the browser back. */
export const AFTER_HAND_BACK: Beat[] = [
  ...browse('Finishing up', 'working', BUTTON),
  pause(1200),
  ...browse('Signed up', 'done', null, { at: 'welcome', fixed: true }),
  { type: 'react', reaction: { kind: 'hop' } },
  pause(900),
  show({
    kind: 'before-after',
    title: 'The button fits now, and sign-up works',
    before: FILLED,
    after: FIXED,
  }),
  {
    type: 'activity',
    entry: {
      title: 'Tried the new signup page',
      detail: 'Found and fixed one bug',
      state: 'done',
    },
  },
  { type: 'mood', mood: 'done', ms: 5000 },
  next('Does it fit on a phone?', FIX_CHIP, 'Plan my day'),
];
