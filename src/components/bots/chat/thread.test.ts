import assert from 'node:assert/strict';
import test from 'node:test';
import type {
  ArtifactRecord,
  BotActivityRow,
  BotDecisionView,
  BotHomeMessage,
  BotHomeSettings,
  TranscriptEvent,
} from '@droidex/protocol';
import {
  makeActivityRow,
  makeDecision,
  makeSnapshot,
} from '../../../features/bot/client.test-fixtures';
import { appSteps, doingOf } from './doing';
import { standingOf } from './jobs';
import { readMessage, threadEntries, withReceipt, wordsOf, writeMessage } from './thread';

const you = (id: string, at: number, patch = {}): BotHomeMessage => ({
  kind: 'user',
  id,
  at,
  text: id,
  delivery: 'delivered',
  ...patch,
});
const itself = (id: string, at: number): BotHomeMessage => ({
  kind: 'bot',
  id,
  at,
  text: id,
  segment: 'home-1',
});
const writing = (text: string): TranscriptEvent => ({
  id: 'live',
  appSessionId: 'home-1',
  sourceSessionId: 'home-1',
  role: 'primary',
  ts: 1,
  kind: 'text',
  text,
});
const nothing = {
  messages: [],
  jobs: [],
  decisions: [],
  settled: [],
  page: null,
  app: null,
  doing: null,
};
const ids = (input: Partial<Parameters<typeof threadEntries>[0]>) =>
  threadEntries({ ...nothing, ...input }).map(({ id }) => id);

test('a job follows the message that asked for it, whatever was said since', () => {
  const jobs = [makeActivityRow({ sourceMessageId: 'ask' })];
  assert.deepEqual(ids({ messages: [you('ask', 1), itself('reply', 2)], jobs }), [
    'ask',
    'c_1',
    'reply',
  ]);
});

test('its page stays in the chat where it went there, above what was said after', () => {
  const messages = [you('ask', 1), itself('done', 9)];
  const page = { chat: 'home-1', since: 4 };
  assert.deepEqual(ids({ messages, page, doing: 'typing' }), ['ask', 'page:4', 'done', 'doing']);
});

test('a text says it was delivered, then read, until the bot texts back', () => {
  const receipts = (...messages: BotHomeMessage[]) =>
    withReceipt(threadEntries({ ...nothing, messages }));
  const read = you('read', 1, { readAt: 4 });
  const waiting = you('waiting', 5, { delivery: 'queued' });
  assert.deepEqual(receipts(read), ['read']);
  assert.deepEqual(receipts(read, waiting), ['read', 'waiting']);
  assert.deepEqual(receipts(read, itself('reply', 6)), []);
  assert.deepEqual(receipts(read, waiting, itself('reply', 6)), ['waiting']);
  // Said before it got to this one, so it answers something else.
  assert.deepEqual(receipts(read, itself('earlier', 3)), ['read']);
});

test('an open question stays last; one you answered or put off stays where that happened', () => {
  const messages = [itself('a', 1), itself('b', 10)];
  const open = makeDecision({ id: 'd_open', createdAt: 5 });
  const later = makeDecision({ id: 'd_later', state: 'deferred', createdAt: 5 });
  const answered = makeDecision({
    id: 'd_done',
    state: 'approved',
    createdAt: 2,
    settlement: { by: 'user', choice: { kind: 'approve' }, at: 12 },
  });
  assert.deepEqual(ids({ messages, decisions: [open, later], settled: [answered] }), [
    'a',
    'd_later',
    'b',
    'd_done',
    'd_open',
  ]);
});

test('a new chat behind the scenes shows only when it runs on another model or account', () => {
  const chat = (id: string, at: number, settings: BotHomeSettings): BotHomeMessage => ({
    kind: 'divider',
    id,
    at,
    segment: id,
    settings,
  });
  const claude: BotHomeSettings = { login: { provider: 'claude' }, modelId: 'opus' };
  const messages = [
    chat('first', 1, claude),
    you('hi', 2),
    chat('renamed', 3, claude),
    chat('harder', 4, { ...claude, reasoningEffort: 'high' }),
    chat('model', 5, { ...claude, modelId: 'sonnet' }),
    chat('agent', 6, { login: { provider: 'codex' }, modelId: 'sonnet' }),
  ];
  assert.deepEqual(ids({ messages }), ['hi', 'model', 'agent']);

  // In a long chat, the one before it is on a page that is not loaded.
  const moved = { ...chat('moved', 8, { ...claude, modelId: 'sonnet' }), previous: claude };
  const renamed = { ...chat('renamed', 8, claude), previous: claude };
  assert.deepEqual(ids({ messages: [you('hi', 7), moved] }), ['hi', 'moved']);
  assert.deepEqual(ids({ messages: [you('hi', 7), renamed] }), ['hi']);
});

test('it shows what each turn is at, and types only words meant for you', () => {
  const doing = (...rows: Partial<TranscriptEvent>[]) =>
    doingOf({
      snapshot: makeSnapshot({
        home: { ...makeSnapshot().home, busy: true, answering: ['ask'] },
        decisions: [],
      }),
      homeLive: rows.map((row) => ({ ...writing(''), ...row })),
    });
  assert.equal(doing(), 'thinking');
  assert.equal(doing(writing('Your build is green.')), 'typing');
  assert.equal(doing(writing('NO_MES')), 'thinking');
  assert.equal(doing({ kind: 'tool_call', toolName: 'WebSearch' }), 'searching');
  assert.equal(doing({ kind: 'tool_call', toolName: 'Bash' }), 'working');
  const between = [{ kind: 'tool_result' }, { kind: 'thinking' }] as const;
  assert.equal(doing({ kind: 'tool_call', toolName: 'Bash' }, ...between), 'working');
});

test('it thinks only over what you said, not after its own words or in a turn of its own', () => {
  const thinks = (answering?: string[]) =>
    doingOf({
      snapshot: makeSnapshot({
        home: { ...makeSnapshot().home, busy: true, answering },
        decisions: [],
      }),
      homeLive: [],
    });
  assert.equal(thinks(['ask']), 'thinking');
  assert.equal(thinks(), null);
});

test('only a step of its own that waits for your yes holds it up, not a question', () => {
  const doing = (patch: Partial<BotDecisionView>) =>
    doingOf({
      snapshot: makeSnapshot({
        home: { ...makeSnapshot().home, busy: true, answering: ['ask'] },
        decisions: [makeDecision({ commitmentId: undefined, ...patch })],
      }),
      homeLive: [],
    });
  const step = { kind: 'native-permission', target: 'git push' } as const;
  assert.equal(
    doing({ subject: { kind: 'user-choice', question: 'When?', options: [] } }),
    'thinking',
  );
  assert.equal(doing({ subject: step }), null);
  assert.equal(doing({ subject: step, state: 'deferred' }), 'thinking', 'it goes on after "Later"');
  assert.equal(doing({ subject: step, state: 'stale' }), 'thinking', 'and after two minutes');
});

test('a job under way counts as working only while an agent is on it', () => {
  const standing = (patch: Partial<BotActivityRow>) =>
    standingOf(makeActivityRow({ status: 'running', ...patch }));
  assert.equal(standing({ working: true }), 'running');
  assert.equal(standing({}), 'waiting');
  assert.equal(standing({ status: 'verified' }), 'done');
});

test('its steps in an app come with their results, and nothing else does', () => {
  const step = (patch: Partial<TranscriptEvent>) => ({ ...writing(''), ...patch });
  const click = { action: 'click', app: 'TextEdit' };
  const rows = [
    step({ id: 'apps', kind: 'tool_call', toolName: 'computer_use', toolArgs: { action: 'apps' } }),
    step({ id: 'bash', kind: 'tool_call', toolName: 'Bash', toolUseId: 'u1' }),
    step({
      id: 'click',
      kind: 'tool_call',
      toolName: 'computer_use',
      toolUseId: 'u2',
      toolArgs: click,
    }),
    step({ id: 'ran', kind: 'tool_result', toolUseId: 'u1' }),
    step({ id: 'clicked', kind: 'tool_result', toolUseId: 'u2' }),
  ];
  assert.deepEqual(
    appSteps(rows).map(({ id }) => id),
    ['click', 'clicked'],
  );
});

test('a message carries what it answers and what came along, and reads back apart from them', () => {
  const files = ['/Users/you/Desktop/two builds.png', '/tmp/notes.pdf'];
  const artifact = {
    id: 'a1',
    kind: 'doc',
    title: 'The "auth" <plan>',
    currentVersion: 2,
    ext: '.md',
    previewText: '',
  } as ArtifactRecord;
  const log = '09:41 build ok\n\n[notes](/tmp/other.pdf)\n09:42 signed';
  const pasted = [{ id: 'p1', text: log }];
  const library = [{ artifact, path: '/lib/objects/4f' }];
  const everything = { text: 'Ship it', pasted, files, library };
  assert.deepEqual(
    readMessage(writeMessage(everything, 'Two builds\nare [green](droidex:job/c_1).')),
    {
      quote: 'Two builds are green.',
      text: 'Ship it',
      pasted: [log],
      files,
      library: [{ id: 'a1', kind: 'doc', title: "The 'auth' ‹plan›", version: 'v2', excerpt: '' }],
    },
  );
  assert.match(
    writeMessage(everything, 'Delete the *.log files in src/**'),
    /^> Delete the \*\.log files in src\/\*\*\n/,
    'it gets your words as they are',
  );
  assert.match(writeMessage(everything), /path="\/lib\/objects\/4f"/);
  const cutShort = writeMessage({ ...everything, files: [] }).slice(0, -9);
  assert.equal(wordsOf(cutShort), 'Ship it');
  const cutInPaste = writeMessage({ ...everything, text: '' }).slice(0, 40);
  assert.equal(wordsOf(cutInPaste), 'Pasted text');
  const wordless = writeMessage({ ...everything, text: '', pasted: [] });
  assert.equal(readMessage(wordless).text, '');
  assert.equal(
    readMessage(writeMessage({ text: 'Yes', pasted: [], files: [], library: [] }, wordless)).quote,
    '3 files',
  );
  assert.deepEqual(readMessage('About "Fix the auth test" (c_1): use tabs'), {
    quote: 'Fix the auth test',
    text: 'use tabs',
    pasted: [],
    files: [],
    library: [],
  });
});
