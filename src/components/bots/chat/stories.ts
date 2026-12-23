// The work the scripted bot can do from start to finish. Every story runs the
// same way: agents start, one gets stuck and the bot answers it, a pull request
// goes green, and it waits for you to merge. Only what is said differs.

import { AGENT_LABELS, BOT_AGENTS, type BotAgent } from '../kit/botAgents';
import type { BotChild, DelegationJob } from '../kit/contract';
import { AGENT_OPTIONS, modelName } from './agentOptions';
import type { Beat } from './botScript';
import { BROWSE_CHIP, change, next, pause, say, show } from './workFlows';

export interface Story {
  /** The text from you that starts it. */
  ask: string;
  /** One agent looks into it and one changes the code, in that order. */
  jobs: [reader: DelegationJob, writer: DelegationJob];
  /** What each agent is doing, first and then next. */
  steps: { reader: [string, string]; writer: [string, string] };
  /** What the writer gets stuck on, and what the bot tells it. */
  question: string;
  answer: string;
  pr: { number: number; title: string; checks: string[] };
  /** What the bot sent back to the writer; when a check caught it, which one, and the step that fixes it. */
  fix: { text: string; caught?: { check: string; step: string } };
  ready: string;
  /** What you might ask before you merge. */
  doubts: { ask: string; answer: string }[];
  done: { activity: string; text: string; learned: string };
}

const reads = {
  role: 'reader',
  autonomy: 'off',
  included: true,
} as const;
const writes = {
  role: 'writer',
  autonomy: 'low',
  included: true,
} as const;

export const STORIES: [Story, ...Story[]] = [
  {
    ask: 'Fix the flaky login tests',
    jobs: [
      {
        ...reads,
        id: 'login-find',
        title: 'Find why they fail',
        why: 'Reading 40 runs is quick work, so a light model is enough. It only reads.',
        provider: 'claude',
        modelId: 'sonnet',
        effort: 'medium',
      },
      {
        ...writes,
        id: 'login-fix',
        title: 'Fix the token clock',
        why: 'Timing bugs hide well. I picked high reasoning so it checks every caller first.',
        provider: 'codex',
        modelId: 'sol',
        effort: 'high',
      },
    ],
    steps: {
      reader: ['Reading the last 40 runs', 'Comparing the 6 that failed'],
      writer: ['Reading auth.test.ts', 'Running 48 tests'],
    },
    question:
      'The test expects tokens to last an hour. The docs say 30 minutes. Which one is right?',
    answer: '30 minutes. It changed last week in #884.',
    pr: {
      number: 911,
      title: 'Fix the token clock',
      checks: ['Typecheck', 'Unit tests', 'Login tests, 50 runs'],
    },
    fix: { text: 'Rename t to token' },
    ready: 'CI is green on #911. The login tests ran 50 times and passed every time.',
    doubts: [
      {
        ask: 'What changed in #911?',
        answer: 'Two files. The test now expects tokens to last 30 minutes, and t is called token.',
      },
      {
        ask: 'Is #911 safe to merge?',
        answer: 'I think so. Only the tests changed, so nothing your users see is different.',
      },
    ],
    done: {
      activity: 'Fixed the flaky login tests',
      text: 'Merged. If a login test fails again, it’s a real bug this time.',
      learned: 'Login tokens last 30 minutes, not an hour.',
    },
  },
  {
    ask: 'Add dark mode to the settings page',
    jobs: [
      {
        ...reads,
        id: 'dark-look',
        title: 'List every fixed color',
        why: 'It only has to find them, so this is quick work.',
        provider: 'grok',
        modelId: 'grok',
        effort: 'low',
      },
      {
        ...writes,
        id: 'dark-build',
        title: 'Swap them for theme colors',
        why: 'It touches every row on the page, so I want careful edits.',
        provider: 'claude',
        modelId: 'opus',
        effort: 'high',
      },
    ],
    steps: {
      reader: ['Searching 14 settings files', 'Checking 31 colors'],
      writer: ['Reading theme.css', 'Editing SettingsRow.tsx'],
    },
    question: 'The delete button has no dark red. Should I add one?',
    answer: 'No, use the one from the sign-out dialog so they match.',
    pr: {
      number: 912,
      title: 'Dark mode for settings',
      checks: ['Typecheck', 'Unit tests', 'Screenshots'],
    },
    fix: {
      text: 'White text on a white search field',
      caught: { check: 'Screenshots', step: 'Fixing the search field' },
    },
    ready: 'That was it. #912 is green now, in light and in dark.',
    doubts: [
      {
        ask: 'What changed in #912?',
        answer:
          'The 31 fixed colors on that page now come from the theme. Light mode looks the same.',
      },
      {
        ask: 'What was wrong with the search field?',
        answer: 'It kept its white background in dark mode, so you couldn’t read what you typed.',
      },
    ],
    done: {
      activity: 'Added dark mode to settings',
      text: 'Merged. Settings follows your theme now.',
      learned: 'New settings rows take their colors from the theme.',
    },
  },
  {
    ask: 'Find out why CI got slow this week',
    jobs: [
      {
        ...reads,
        id: 'ci-time',
        title: 'Time the last 60 runs',
        why: 'Lots of logs and no edits. A fast model is plenty.',
        provider: 'droid',
        modelId: 'core',
        effort: 'low',
      },
      {
        ...writes,
        id: 'ci-cache',
        title: 'Get the install cache back',
        why: 'A small change, but every run depends on it.',
        provider: 'opencode',
        modelId: 'kimi',
        effort: 'high',
      },
    ],
    steps: {
      reader: ['Reading 60 runs', 'Comparing Monday with last week'],
      writer: ['Reading ci.yml', 'Trying it on a branch'],
    },
    question:
      'Since #897 the cache key has the date in it, so it never matches. Take the date out?',
    answer: 'Yes. Use the lockfile, so it only changes when the packages do.',
    pr: {
      number: 913,
      title: 'Key the install cache on the lockfile',
      checks: ['Typecheck', 'Unit tests', 'Lint'],
    },
    fix: { text: 'Keep a separate cache for Windows' },
    ready: 'Found it. Every run was installing from scratch: 19 minutes, up from 6. #913 fixes it.',
    doubts: [
      {
        ask: 'What broke it?',
        answer: '#897, on Monday. It put the date in the cache key, so nothing was ever reused.',
      },
      {
        ask: 'How fast is #913?',
        answer: '6 minutes and 10 seconds on its own branch.',
      },
    ],
    done: {
      activity: 'Got CI back to 6 minutes',
      text: 'Merged. CI is back to about 6 minutes.',
      learned: 'The install cache is keyed on the lockfile, never the date.',
    },
  },
];

const asChild = (job: DelegationJob): BotChild => ({
  chat: job.id,
  role: job.role,
  provider: job.provider,
  modelName: modelName(job.modelId),
  reasoningEffort: job.effort,
  state: 'starting',
  title: job.title,
});

/** Each job goes to the agent it suits, or to someone else on your team when that one is not. */
function handOut(jobs: Story['jobs'], team: readonly BotAgent[]): DelegationJob[] {
  const spare = team.filter((agent) => !jobs.some((job) => job.provider === agent));
  return jobs.map((job) => {
    if (team.includes(job.provider)) return job;
    const provider = spare.shift() ?? team[0];
    const model = AGENT_OPTIONS.find((option) => option.provider === provider)?.models[0];
    if (!model) return job;
    const effort = model.efforts.includes(job.effort) ? job.effort : model.efforts[0];
    return { ...job, provider, modelId: model.id, effort };
  });
}

/** `team` is who could start right now; with nobody, the bot says so and shows how it would go. */
export function startStory(story: Story, team: readonly BotAgent[]): Beat[] {
  const ready = team.length > 0;
  const jobs = handOut(story.jobs, ready ? team : BOT_AGENTS);
  const caveat = ready
    ? []
    : [say('I can’t start for real without an agent and a project. Here’s how it would go.')];
  return [
    ...caveat,
    say('On it. Two agents can sort this out.'),
    show({ kind: 'team', agents: jobs.map(asChild) }),
    ...agentsWork(story, jobs[1]),
  ];
}

const CHECK_MS = 1100;

function agentsWork(story: Story, writer: DelegationJob): Beat[] {
  const { number, title, checks } = story.pr;
  const by = AGENT_LABELS[writer.provider];
  const { text: fixed, caught } = story.fix;
  const fix = change('pull-request', (item) => ({ ...item, fixes: [{ text: fixed, by }] }));
  const last = checks.length - 1;

  return [
    { type: 'mood', mood: 'working' },
    pause(900),
    agentIs('reader', 'running', story.steps.reader[0]),
    agentIs('writer', 'running', story.steps.writer[0]),
    pause(2600),
    agentIs('reader', 'running', story.steps.reader[1]),
    agentIs('writer', 'running', story.steps.writer[1]),
    pause(1600),
    agentIs('reader', 'idle'),
    show({
      kind: 'talk',
      provider: writer.provider,
      task: writer.title,
      turns: [
        { id: 'ask', from: 'agent', text: story.question },
        { id: 'answer', from: 'bot', text: story.answer },
      ],
    }),
    pause(2400),
    agentIs('writer', 'idle'),
    show({
      kind: 'pull-request',
      pr: {
        number,
        title,
        base: 'main',
        state: 'open',
        checks: checks.map((name) => ({ name, state: 'pending' })),
      },
      fixes: [],
      merging: false,
    }),
    ...checks.slice(0, last).flatMap((name) => [pause(CHECK_MS), checkIs(name, 'passed')]),
    pause(CHECK_MS),
    ...(caught
      ? [
          checkIs(caught.check, 'failed'),
          say(`${caught.check} came back red. I sent it back to ${by}.`),
          agentIs('writer', 'running', caught.step),
          pause(3000),
          agentIs('writer', 'idle'),
          checkIs(caught.check, 'pending'),
          pause(CHECK_MS),
        ]
      : []),
    fix,
    checkIs(checks[last], 'passed'),
    { type: 'mood', mood: 'needs_you' },
    say(story.ready),
    next(...story.doubts.map(({ ask }) => ask)),
  ];
}

/** Where the agent in this role stands now, unless you have stopped it. */
const agentIs = (role: BotChild['role'], state: 'running' | 'idle', now?: string): Beat =>
  change('team', (item) => ({
    ...item,
    agents: item.agents.map((agent) =>
      agent.state === 'stopped' || agent.role !== role ? agent : { ...agent, state, now },
    ),
  }));

const checkIs = (name: string, state: 'pending' | 'passed' | 'failed'): Beat =>
  change('pull-request', (item) => ({
    ...item,
    pr: {
      ...item.pr,
      checks: item.pr.checks.map((check) => (check.name === name ? { ...check, state } : check)),
    },
  }));

export function afterMerge(pr: number): Beat[] {
  const story = STORIES.find((candidate) => candidate.pr.number === pr);
  if (!story) return [];
  return [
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
        title: story.done.activity,
        detail: `Merged as #${String(pr)}`,
        state: 'done',
        app: 'github',
      },
    },
    say(story.done.text),
    show({ kind: 'memory', text: story.done.learned, saved: false }),
    next(BROWSE_CHIP, ...STORIES.filter((other) => other !== story).map(({ ask }) => ask)),
  ];
}
