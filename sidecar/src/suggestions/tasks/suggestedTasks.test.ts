import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test, { type TestContext } from 'node:test';
import type { SessionSummary, SuggestedTask } from '@droidex/protocol';
import { HistoryIndexDatabase } from '../../historyIndexDatabase.js';
import { sqliteFts5UnavailableSkipReason } from '../../historySearchSchema.js';
import { openTasks, settledTasks, type TaskEvidence } from './reconcileTasks.js';
import { SuggestedTasks } from './SuggestedTasks.js';
import { saidTasks } from './taskSignals.js';

const DAY = 24 * 60 * 60 * 1_000;

type Said = [chat: string, by: TaskEvidence['by'], text: string];

/** What stays open after these were said, a day apart. */
function openAfter(...said: Said[]) {
  const now = Date.now();
  const evidence = said.map(([chat, by, text], index) => ({
    chat: by === 'commit' ? undefined : chat,
    by,
    text,
    ts: now - (said.length - index) * DAY,
  }));
  const signals = evidence.flatMap(({ chat, by, text, ts }) =>
    chat === undefined || by !== 'user'
      ? []
      : saidTasks(text).map((task) => ({ ...task, author: by, chat, ts })),
  );
  return openTasks(signals, evidence, now, []);
}

test('work one harness put off and another finished is suggested only for what is left', () => {
  const [task, ...others] = openAfter(
    ['claude', 'user', "Don't forget about pairing retry and cancel recovery."],
    ['codex', 'user', 'Can you do the pairing retry?'],
    ['codex', 'agent', 'Pairing retry is done and covered by a test.'],
  );
  assert.deepEqual(others, []);
  assert.equal(task.title, 'Finish pairing cancel recovery');
  assert.deepEqual(task.done, ['pairing retry']);
  assert.deepEqual(
    task.sources.map(({ chat }) => chat),
    ['claude', 'codex'],
  );
});

test('nothing is suggested once it is called off, finished, unclear or was never the user’s', () => {
  const later = 'We still need to rate limit the login endpoint.';
  assert.equal(openAfter(['a', 'user', later]).length, 1);
  const settled: Said[][] = [
    [['a', 'user', 'actually never mind']],
    [['b', 'user', 'never mind the login endpoint rate limit']],
    [['b', 'agent', 'The login endpoint rate limit is implemented.']],
    [['b', 'agent', 'The login endpoint rate limit is in place, but the docs still need work.']],
    [['', 'commit', 'Rate limit the login endpoint (#41)']],
    [['b', 'user', 'look at the login endpoint rate limit']],
  ];
  for (const after of settled) assert.deepEqual(openAfter(['a', 'user', later], ...after), []);
  assert.deepEqual(openAfter(['a', 'user', `> ${later}\nwhat does this mean?`]), []);
  assert.deepEqual(
    openAfter(['a', 'user', 'We still need to rotate the api key: sk-test-abcdefgh12345678']),
    [],
  );
});

test(
  'what the user hid stays hidden after the index is rebuilt, and workspaces never mix',
  { skip: sqliteFts5UnavailableSkipReason() },
  async (t) => {
    const home = homeFor(t);
    const chats = [
      writeChat(home, 'shop', 'We still need to rate limit the login endpoint.'),
      writeChat(home, 'shop', 'We still need to export the invoices as CSV.'),
      writeChat(home, 'blog', 'We still need to resize the cover images.'),
    ];

    const first = await openSuggestions(home, 'index', chats);
    await first.read(join(home, 'shop'));
    const found = first.shown();
    assert.deepEqual(found.map(({ title }) => title).sort(), [
      'Export the invoices as CSV',
      'Rate limit the login endpoint',
    ]);
    first.tasks.hide(join(home, 'shop'), found[0].key);
    await first.close();

    const rebuilt = await openSuggestions(home, 'rebuilt-index', chats);
    await rebuilt.read(join(home, 'shop'));
    assert.deepEqual(rebuilt.shown(), [found[1]]);
    rebuilt.tasks.restore(join(home, 'shop'), found[0].key);
    assert.deepEqual(rebuilt.shown(), found);
    await rebuilt.close();
  },
);

test('a brief stays until it is sent, withdrawn or finished in another chat', async (t) => {
  const home = homeFor(t);
  const chats = [writeChat(home, 'shop', 'Fix the cart'), writeChat(home, 'shop', 'Look around')];
  const [author, other] = chats.map(({ appSessionId }) => appSessionId);
  const brief = {
    title: 'Round invoice totals per order, after #12',
    prompt: 'Background: the cart rounds each line.\nTask: round invoice totals per order.',
  };
  const { tasks, shown, index, read, close } = await openSuggestions(home, 'index', chats);
  t.after(close);
  await read(join(home, 'shop'));

  tasks.suggest(author, brief);
  assert.equal(shown()[0].prompt, brief.prompt);
  assert.throws(() => tasks.withdraw(other, 'Something else entirely'), /No suggested task/);
  assert.equal(tasks.started(other, 'Look at the shipping page'), false);
  assert.equal(tasks.started(other, `${brief.prompt}\nKeep it small.`), true);
  assert.deepEqual(shown(), []);

  // Work that only sounds alike keeps its own brief.
  tasks.suggest(author, { ...brief, title: 'Load the sidecar archive on Windows' });
  tasks.suggest(author, { ...brief, title: 'Load the sidecar archive on Linux' });
  assert.equal(shown().length, 2);
  tasks.withdraw(other, 'Load the sidecar archive on Windows');
  tasks.withdraw(other, 'Load the sidecar archive on Linux');

  // Sending one leaves the others, and its words are not taken for the user's.
  const retry = { title: 'Add a pairing retry button', prompt: `${brief.prompt}\nGoal: retry.` };
  const sent = `${brief.prompt}\nGoal: totals match.\nLimits: the pairing retry button is added.`;
  tasks.suggest(author, retry);
  tasks.suggest(author, { title: brief.title, prompt: sent });
  const sentAt = Date.now() + 1_000;
  const opened = writeChat(home, 'shop', sent, sentAt);
  const fork = writeChat(home, 'shop', sent, sentAt);
  chats.push(opened, fork);
  assert.equal(tasks.started(opened.appSessionId, sent), true);
  index([opened, fork]);
  tasks.forget();
  await read(join(home, 'shop'));
  assert.deepEqual(
    shown().map(({ title }) => title),
    [retry.title],
  );
  tasks.withdraw(other, retry.title);

  tasks.suggest(author, brief);
  tasks.hide(join(home, 'shop'), shown()[0].key);
  assert.throws(() => tasks.suggest(other, brief), /chose not to be suggested/);

  const written = [{ key: 'k', title: brief.title, chat: author, ts: 1 }];
  const later = (by: TaskEvidence['by'], text: string, chat?: string) =>
    settledTasks(written, [{ ts: 2, by, text, chat }]).length;
  assert.equal(later('commit', 'Merge pull request #12: cart fixes'), 0);
  assert.equal(later('agent', 'I added a suggestion: round invoice totals per order.', author), 0);
  assert.equal(later('agent', 'Done: round invoice totals per order.', other), 1);
  assert.equal(later('commit', 'Round invoice totals per order'), 1);
  assert.equal(later('user', "Don't bother with invoice tests.", other), 0);
  assert.equal(later('user', 'Never mind the invoice totals.', other), 1);
});

/** A home folder of the test's own, where the index finds only the chats written there. */
function homeFor(t: TestContext): string {
  const home = mkdtempSync(join(tmpdir(), 'droidex-tasks-'));
  const previous = { HOME: process.env.HOME, userData: process.env.DROIDEX_USER_DATA_DIR };
  process.env.HOME = home;
  process.env.DROIDEX_USER_DATA_DIR = join(home, 'profile');
  t.after(() => {
    process.env.HOME = previous.HOME;
    if (previous.userData === undefined) delete process.env.DROIDEX_USER_DATA_DIR;
    else process.env.DROIDEX_USER_DATA_DIR = previous.userData;
    rmSync(home, { recursive: true, force: true });
  });
  return home;
}

let written = 0;

function writeChat(
  home: string,
  folder: string,
  prompt: string,
  at = Date.now() - DAY,
): SessionSummary {
  const id = `chat-${String((written += 1))}`;
  const cwd = join(home, folder);
  const sessions = join(home, '.factory', 'sessions');
  mkdirSync(cwd, { recursive: true });
  mkdirSync(sessions, { recursive: true });
  const message = (role: string, text: string, ts: number) => ({
    id: `${id}-${role}`,
    type: 'message',
    timestamp: new Date(ts).toISOString(),
    message: { role, content: [{ type: 'text', text }] },
  });
  const lines = [
    { type: 'session_start', cwd, sessionTitle: id, settings: { interactionMode: 'auto' } },
    message('user', prompt, at),
    message('assistant', 'Noted.', at + 1),
  ];
  writeFileSync(
    join(sessions, `${id}.jsonl`),
    lines.map((line) => `${JSON.stringify(line)}\n`).join(''),
  );
  return { appSessionId: id, title: id, cwd, role: 'primary', updatedAt: at } as SessionSummary;
}

/** The real index and store over the chats in `home`. Another index name is a rebuilt index. */
async function openSuggestions(home: string, index: string, chats: SessionSummary[]) {
  const directory = join(home, index);
  mkdirSync(directory);
  const canonical = join(directory, 'session-index.sqlite');
  const db = new DatabaseSync(canonical);
  db.exec(`
    CREATE TABLE app_sessions (
      app_session_id TEXT PRIMARY KEY,
      provider_session_id TEXT NOT NULL,
      compacted_from_provider_session_ids TEXT NOT NULL DEFAULT '[]',
      updated_at INTEGER NOT NULL
    );
    CREATE TABLE child_sessions (
      parent_app_session_id TEXT NOT NULL,
      child_session_id TEXT NOT NULL,
      provider_session_id TEXT NOT NULL,
      previous_provider_session_ids TEXT NOT NULL DEFAULT '[]',
      PRIMARY KEY (parent_app_session_id, child_session_id)
    );
    CREATE TABLE settings (scope TEXT PRIMARY KEY, value_json TEXT NOT NULL, updated_at INTEGER NOT NULL)
  `);
  // Droid chats that DROIDEX did not open are left out of the index.
  const own = db.prepare(
    'INSERT INTO app_sessions (app_session_id, provider_session_id, updated_at) VALUES (?, ?, ?)',
  );
  const register = (added: SessionSummary[]) => {
    for (const { appSessionId, updatedAt } of added) own.run(appSessionId, appSessionId, updatedAt);
  };
  register(chats);
  const history = new HistoryIndexDatabase(canonical);
  history.reconcileSessionFiles();
  let shown: SuggestedTask[] = [];
  const published = new EventEmitter();
  const tasks = new SuggestedTasks({
    emit: (event) => {
      if (event.type !== 'suggestions.tasks') return;
      shown = event.tasks;
      published.emit('tasks');
    },
    wants: () => true,
    history: () => ({
      openTasks: (request) => history.openTasks(request),
      forgetTasks: async () => {
        history.forgetTasks();
      },
    }),
    whenHistoryKnown: async () => undefined,
    chats: () => chats,
    chat: (id) => chats.find(({ appSessionId }) => appSessionId === id),
    organization: () => undefined,
    isOwnChat: () => true,
    pullRequests: () => [],
    liveSessionFile: () => undefined,
  });
  return {
    tasks,
    shown: () => shown,
    index: (added: SessionSummary[]) => {
      register(added);
      history.reconcileSessionFiles();
    },
    /** The saved result is published at once, and the fresh reading after it. */
    read: async (cwd: string): Promise<void> => {
      const saved = once(published, 'tasks');
      tasks.show(cwd);
      await saved;
      await once(published, 'tasks');
    },
    close: async () => {
      tasks.close();
      db.close();
      await history.close();
    },
  };
}
