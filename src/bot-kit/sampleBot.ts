// The kit has no sidecar. This answers for it at the client, so the app's own
// parts show a sample day here and respond to what you press.

import {
  BOT_TOOL_ROLES,
  type BotActivityDetail,
  type BotActivityRow,
  type BotDecisionChoice,
  type BotDecisionView,
  type BotHomeMessage,
  type BotReceiptState,
  type BotSnapshot,
  type ProviderKind,
  type SessionSummary,
  type TranscriptEvent,
} from '@droidex/protocol';
import { appearanceOf } from '../components/bots/botView';
import { CURATED_LOOKS } from '../components/bots/chat/curatedLooks';
import { bot } from '../features/bot/bot';
import type { BotClient, BotClientState } from '../features/bot/client';
import { SAMPLE_AGENTS } from './sampleBots';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const NOW = Date.now();
const HOME = 'home-1';
const CLAUDE = { provider: 'claude' } as const;
const CODEX = { provider: 'codex' } as const;

const LOGIN_JOB: BotActivityRow = {
  commitmentId: 'c_login',
  revision: 1,
  title: 'Fix the login that drops people out',
  sourceMessageId: 'm1',
  status: 'running',
  working: true,
  preview: 'Two agents on it. The fix is written and tests are running.',
  criteria: [
    {
      id: 'k1',
      text: 'The refresh test passes',
      evidence: 'ci',
      state: 'verified',
      fact: { evidenceId: 'e1', boundTo: '4f2c1e0', summary: '12 of 12 pass', readAt: NOW },
    },
    { id: 'k2', text: 'Nobody is signed out within a day', evidence: 'review', state: 'missing' },
  ],
  changedAt: NOW - 4 * MINUTE,
  actions: [],
  outputs: [],
};

const LOGIN_DETAIL: BotActivityDetail = {
  ...LOGIN_JOB,
  goal: 'People stay signed in for as long as their session lasts.',
  scope: 'The auth package',
  source: { text: 'People keep getting logged out. Can you fix it?', at: NOW - 3 * HOUR },
  timeline: [
    {
      at: NOW - 2.9 * HOUR,
      kind: 'report',
      text: 'The refresh runs after the token has expired.',
      chat: 'chat-1',
    },
    { at: NOW - 2 * HOUR, kind: 'report', text: 'Wrote a test that fails first.', chat: 'chat-2' },
  ],
  children: [
    {
      chat: 'chat-1',
      epoch: 1,
      role: 'writer',
      kind: 'implement',
      login: CLAUDE,
      modelId: 'opus',
      reasoningEffort: 'high',
      autonomy: 'high',
      settingsRevision: 0,
      state: 'running',
      title: 'Rewrite the refresh',
    },
    {
      chat: 'chat-2',
      epoch: 1,
      role: 'reader',
      kind: 'review',
      login: CODEX,
      modelId: 'sol',
      reasoningEffort: 'medium',
      autonomy: 'low',
      settingsRevision: 0,
      state: 'idle',
      done: true,
      title: 'Test the refresh first',
    },
  ],
  pullRequests: [],
  chats: [{ chat: 'mine-1', handled: true }, { chat: 'mine-3' }, { chat: 'mine-2' }],
  decisions: [],
};

const CHAT = {
  sessionPurpose: 'chat',
  interactionMode: 'auto',
  role: 'primary',
  goal: '',
  cwd: '/code/app',
  autonomy: 'medium',
  tokensIn: 0,
  tokensOut: 0,
  contextTokens: 0,
  createdAt: NOW - 5 * HOUR,
} as const;

/** The user's own chats that the job depends on. */
export const SAMPLE_CHATS: SessionSummary[] = [
  {
    ...CHAT,
    features: [],
    appSessionId: 'mine-1',
    provider: 'claude',
    title: 'Move the session store to Redis',
    phase: 'running',
    streaming: true,
    updatedAt: NOW - MINUTE,
  },
  {
    ...CHAT,
    features: [],
    appSessionId: 'mine-3',
    provider: 'droid',
    title: 'Plan the new sign-in page',
    phase: 'paused',
    streaming: false,
    updatedAt: NOW - 20 * MINUTE,
  },
  {
    ...CHAT,
    features: [],
    appSessionId: 'mine-2',
    provider: 'codex',
    title: 'Release notes for 1.8',
    phase: 'paused',
    streaming: false,
    updatedAt: NOW - 2 * HOUR,
  },
];

export const QUESTION: BotDecisionView = {
  id: 'd_when',
  revision: 1,
  subject: {
    kind: 'user-choice',
    question: 'The fix is ready. When should it go out?',
    options: ['Right away', 'Tonight', 'Monday morning'],
    recommendation: 'Tonight',
  },
  state: 'open',
  awaitsUser: true,
  createdAt: NOW - 3 * MINUTE,
};

const LOGIN: Partial<Record<ProviderKind, { label: string; reason?: string }>> = {
  claude: { label: 'Claude Code' },
  codex: { label: 'Codex' },
  droid: { label: 'Factory Droid', reason: 'Sign in to Factory Droid first.' },
};

/** Two are signed in and one is not, as on most computers. */
const CUSTOMIZE: BotSnapshot['customize'] = SAMPLE_AGENTS.flatMap(({ provider, models }) => {
  const login = LOGIN[provider];
  if (!login) return [];
  return {
    provider,
    logins: [{ ...login, login: { provider }, connected: !login.reason }],
    roles: BOT_TOOL_ROLES.map((role) => ({ role, available: true, scope: '' })),
    models: models.map(({ name, ...model }) => ({ ...model, displayName: name })),
  };
});

const SNAPSHOT: BotSnapshot = {
  botId: 'bot-1',
  seq: 0,
  paused: false,
  profile: { appearance: appearanceOf(CURATED_LOOKS[0], 'blue'), revision: 0 },
  instructions: { text: '', limit: 4000, revision: 0 },
  memory: {
    items: [
      { id: 'n1', text: 'Holds Friday releases until Monday morning.', at: NOW - 26 * HOUR },
      { id: 'n2', text: 'Likes small pull requests with the test first.', at: NOW - 2 * HOUR },
    ],
    revision: 0,
  },
  home: {
    generation: 0,
    activeAppSessionId: HOME,
    settings: { login: CODEX, modelId: 'sol', reasoningEffort: 'medium' },
    settingsRevision: 0,
    busy: false,
    queued: [],
  },
  delegation: {
    logins: [],
    pins: [],
    depthModels: [],
    workspaces: [],
    unmetered: false,
    extraUsage: false,
    quotaShare: 90,
    revision: 0,
  },
  rules: { items: [], revision: 0 },
  reminders: [
    { id: 'r1', at: NOW + 2 * HOUR, text: 'Check that both builds are signed.', repeat: 'daily' },
    { id: 'r2', at: NOW + 27 * HOUR, text: 'Ask about the pricing page.' },
    { id: 'r3', at: NOW + 98 * HOUR, text: 'Tidy the open pull requests.', repeat: 'weekly' },
  ],
  quota: [
    { login: CLAUDE, state: 'below', usedPercent: 42, resetsAt: NOW + 3 * HOUR },
    { login: CODEX, state: 'below', usedPercent: 71, resetsAt: NOW + 20 * HOUR },
  ],
  customize: CUSTOMIZE,
  decisions: [QUESTION],
  activity: [LOGIN_JOB],
};

/** Long enough to open in the reading sheet at its full height. */
export const LONG_REPLY = `Found it. People get logged out because the refresh starts after the token has expired, so the first request of the minute fails and the app takes that as a sign-out.

## What happens now

1. The access token lasts an hour, and nothing looks at it until a request fails.
2. Every open tab notices at once and asks for a new one. The server takes the first and turns the others down.
3. A tab that was turned down clears the session, and that signs out the rest.

It shows up most in the morning, when a laptop wakes with eight tabs open.

## What I’d change

- **Refresh early.** A minute before the token expires, on a timer that also runs when the computer wakes.
- **Refresh once.** The first tab takes a lock and the others wait for its answer.
- **Keep the session when a refresh fails.** Only a clear “no” from the server signs you out; a dropped connection tries again.

The core of it is small:

\`\`\`ts
const lock = await navigator.locks.request('refresh', async () => {
  if (!expiresWithin(session, 60_000)) return session;
  return refresh(session);
});
\`\`\`

## What it touches

| File | Change |
| --- | --- |
| \`refresh.ts\` | The timer and the lock |
| \`session.ts\` | What counts as signed out |
| \`refresh.test.ts\` | Eight tabs, a laptop waking, no connection |

## Before it goes out

The tests cover the three cases above. I’d still leave it on staging overnight, since the bug needs a real hour to show itself. If the morning is quiet, it can go out with the next release.

Two things I left alone: the “remember me” box, which has its own expiry, and the old mobile endpoint, which nothing has called since October.`;

const MESSAGES: BotHomeMessage[] = [
  {
    kind: 'user',
    id: 'm1',
    at: NOW - 3 * HOUR,
    text: 'People keep getting logged out. Can you fix it?',
    delivery: 'delivered',
    reaction: '👍',
  },
  {
    kind: 'bot',
    id: 'b1',
    at: NOW - 3 * HOUR + MINUTE,
    text: 'On it. One agent traces the refresh, another writes a test that fails first.',
    segment: HOME,
  },
  { kind: 'bot', id: 'b3', at: NOW - 2.5 * HOUR, text: LONG_REPLY, segment: HOME },
  {
    kind: 'user',
    id: 'm2',
    at: NOW - 6 * MINUTE,
    text: 'How’s it going?',
    delivery: 'delivered',
  },
  {
    kind: 'bot',
    id: 'b2',
    at: NOW - 5 * MINUTE,
    text: 'Nearly there. The [login fix](droidex:job/c_login) is written:\n\n- the refresh runs a minute early\n- 12 of 12 tests pass',
    segment: HOME,
  },
];

let state: BotClientState = {
  status: 'ready',
  syncing: false,
  snapshot: SNAPSHOT,
  homeMessages: MESSAGES,
  homeSending: [],
  homeLoaded: true,
  homeNextCursor: undefined,
  homeLive: [],
  chats: {},
  files: [],
  filesLoaded: true,
  activityDetails: { [LOGIN_JOB.commitmentId]: LOGIN_DETAIL },
  error: null,
};
const listeners = new Set<() => void>();

function publish(changes: Partial<BotClientState>) {
  state = { ...state, ...changes };
  listeners.forEach((listener) => {
    listener();
  });
}

const snapshotNow = () => state.snapshot ?? SNAPSHOT;

function change(changes: Partial<BotSnapshot>) {
  publish({ snapshot: { ...snapshotNow(), ...changes } });
  return Promise.resolve({ ok: true as const, seq: 0 });
}

function changeMessage(
  id: string,
  changes: { delivery?: BotReceiptState; readAt?: number; reaction?: string },
) {
  publish({
    homeMessages: state.homeMessages.map((message) =>
      message.id === id ? { ...message, ...changes } : message,
    ),
  });
}

const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));

/** What it is at right now, as the sidecar streams it. */
function live(row: Pick<TranscriptEvent, 'kind' | 'toolName' | 'toolArgs' | 'text'>) {
  const event = { id: 'live', appSessionId: HOME, sourceSessionId: HOME, role: 'primary', ts: 0 };
  publish({ homeLive: [{ ...event, ...row } as TranscriptEvent] });
}

const STEPS = [
  { kind: 'tool_call', toolName: 'Grep', toolArgs: { pattern: 'refresh' } },
  { kind: 'tool_call', toolName: 'Edit' },
  { kind: 'text', text: 'This is the kit' },
] as const;

/** Reads it, thinks, looks something up, works and texts back, slow enough to see each. */
async function answer(id: string) {
  await pause(900);
  const sent = state.homeMessages.find((message) => message.id === id);
  if (sent?.kind !== 'user' || sent.delivery === 'cancelled') return;
  changeMessage(id, { delivery: 'delivered', readAt: Date.now() });
  void change({ home: { ...snapshotNow().home, busy: true, answering: [id], queued: [] } });
  await pause(2600);
  for (const step of STEPS) {
    if (!snapshotNow().home.busy) return;
    live(step);
    await pause(3200);
  }
  if (!snapshotNow().home.busy) return;
  const text = 'This is the kit, so nobody is behind me. In the app I’d be on it.';
  publish({
    homeMessages: [
      ...state.homeMessages,
      { kind: 'bot', id: `to-${id}`, at: Date.now(), text, segment: HOME },
    ],
  });
  void rest();
}

function rest() {
  publish({ homeLive: [] });
  return change({ home: { ...snapshotNow().home, busy: false, answering: undefined } });
}

/** Your answer was all the job still needed. */
async function finishJob() {
  await pause(1500);
  const over = { status: 'verified', preview: 'Done and checked.', changedAt: Date.now() } as const;
  publish({ activityDetails: { [LOGIN_JOB.commitmentId]: { ...LOGIN_DETAIL, ...over } } });
  void change({ activity: [{ ...LOGIN_JOB, ...over }] });
}

function settled(decision: BotDecisionView, choice: BotDecisionChoice): BotDecisionView {
  if (choice.kind === 'later') return { ...decision, state: 'deferred' };
  return {
    ...decision,
    awaitsUser: false,
    state: choice.kind === 'deny' ? 'denied' : 'approved',
    settlement: { by: 'user', choice, at: Date.now() },
  };
}

const sample: Partial<BotClient> = {
  getState: () => state,
  subscribe: (listener) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
  open: () => Promise.resolve(snapshotNow()),
  refresh: () => Promise.resolve(snapshotNow()),
  readHome: () => Promise.resolve({ ok: true, messages: [...state.homeMessages] }),
  sendHomeMessage: (text) => {
    const id = crypto.randomUUID();
    const at = Date.now();
    publish({
      homeMessages: [...state.homeMessages, { kind: 'user', id, at, text, delivery: 'queued' }],
    });
    void change({ home: { ...snapshotNow().home, queued: [{ messageId: id, text, at }] } });
    void answer(id);
    return Promise.resolve({ ok: true, messageId: id });
  },
  withdrawHomeMessage: (id) => {
    changeMessage(id, { delivery: 'cancelled' });
    return Promise.resolve({ ok: true, seq: 0 });
  },
  stopHome: rest,
  reactToMessage: ({ messageId, reaction }) => {
    changeMessage(messageId, { reaction: reaction ?? undefined });
    return Promise.resolve({ ok: true, seq: 0 });
  },
  settleDecision: ({ choice }) => {
    const decision = settled(QUESTION, choice);
    void change({ decisions: decision.awaitsUser ? [decision] : [] });
    if (!decision.awaitsUser) void finishJob();
    return Promise.resolve({ ok: true, seq: 0, decision });
  },
  updateProfile: ({ changes }) => {
    const kept = Object.entries({ ...snapshotNow().profile, ...changes });
    const profile = Object.fromEntries(kept.filter(([, value]) => value !== null));
    return change({ profile: { ...profile, revision: 0 } });
  },
  updateHomeSettings: ({ changes }) => {
    const { home, customize } = snapshotNow();
    const login = changes.login ?? home.settings?.login ?? CODEX;
    const { models } =
      customize.find(({ provider }) => provider === login.provider) ?? customize[0];
    const wanted = changes.modelId ?? home.settings?.modelId;
    const { id: modelId } = models.find(({ id }) => id === wanted) ?? models[0];
    const reasoningEffort = changes.reasoningEffort ?? home.settings?.reasoningEffort;
    void change({ home: { ...home, settings: { login, modelId, reasoningEffort } } });
    return Promise.resolve({ ok: true, requestId: '', fields: {} });
  },
  updateInstructions: ({ text }) =>
    change({ instructions: { ...snapshotNow().instructions, text } }),
  updateMemory: ({ items }) =>
    change({
      memory: {
        items: items.map(({ id, text }) => ({
          id: id ?? crypto.randomUUID(),
          text,
          at: snapshotNow().memory.items.find((one) => one.id === id)?.at ?? Date.now(),
        })),
        revision: 0,
      },
    }),
  updateDelegation: ({ delegation }) => change({ delegation: { ...delegation, revision: 0 } }),
  cancelReminder: (id) =>
    change({ reminders: snapshotNow().reminders.filter((reminder) => reminder.id !== id) }),
  pause: () => change({ paused: true }),
  resume: () => change({ paused: false }),
  readActivity: (id) => Promise.resolve({ ok: true, seq: 0, detail: state.activityDetails[id] }),
  trackActivityDetail: () => () => undefined,
  listFiles: () => Promise.resolve({ ok: true, seq: 0, rows: [] }),
  readChat: (chat) => {
    publish({ chats: { ...state.chats, [chat]: { rows: [], loaded: true } } });
    return Promise.resolve({ ok: true, rows: [] });
  },
  trackChat: () => () => undefined,
  updateChatSettings: ({ chat, changes }) => {
    const { activityDetails } = state;
    const job = activityDetails[LOGIN_JOB.commitmentId];
    const children = job.children.map((child) =>
      child.chat === chat ? { ...child, ...changes } : child,
    );
    publish({ activityDetails: { [job.commitmentId]: { ...job, children } } });
    return Promise.resolve({ ok: true, fields: {}, settingsRevision: 0 });
  },
};

export function startSampleBot(): void {
  Object.assign(bot, sample);
}
