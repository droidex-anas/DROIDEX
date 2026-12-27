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
import { IdeaReader, type IdeaReaderHost } from './IdeaReader.js';
import { SuggestedTasks } from './SuggestedTasks.js';
import type { TypedPromptsOf } from './typedMessages.js';

const DAY = 24 * 60 * 60 * 1_000;

test('a chat that broke off is suggested until its work is finished, dropped or gone on with', () => {
  const now = Date.now();
  const broken = {
    author: 'user' as const,
    title: 'Continue “Rate limit the login endpoint”',
    subject: 'Rate limit the login endpoint',
    quote: 'Rate limit the login endpoint.',
    ts: now - 2 * DAY,
    chat: 'a',
  };
  const openAfter = (by: TaskEvidence['by'], text: string, chat = 'b') =>
    openTasks([broken], [{ by, text, chat, ts: now - DAY }], now, []).length;
  assert.equal(openAfter('agent', 'The invoices are exported.'), 1);
  assert.equal(openAfter('user', 'actually never mind', 'a'), 0);
  assert.equal(openAfter('user', 'never mind the login endpoint rate limit'), 0);
  assert.equal(openAfter('agent', 'The login endpoint rate limit is implemented.'), 0);
  assert.equal(openAfter('commit', 'Rate limit the login endpoint (#41)'), 0);
  assert.equal(openAfter('user', 'Rate limit the login endpoint.'), 0);
});

test(
  'what the user hid stays hidden after the index is rebuilt, and workspaces never mix',
  { skip: sqliteFts5UnavailableSkipReason() },
  async (t) => {
    const home = homeFor(t);
    const chats = [
      writeChat(home, 'shop', 'Rate limit the login endpoint', { failed: true }),
      writeChat(home, 'shop', 'Export the invoices as CSV', { failed: true }),
      writeChat(home, 'blog', 'Resize the cover images', { failed: true }),
      writeChat(home, 'shop', 'Rename the pier page'),
    ];

    const first = await openSuggestions(home, 'index', chats);
    await first.read(join(home, 'shop'));
    const found = first.shown();
    assert.deepEqual(found.map(({ title }) => title).sort(), [
      'Continue “Export the invoices as CSV”',
      'Continue “Rate limit the login endpoint”',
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
  const opened = writeChat(home, 'shop', sent, { at: sentAt, failed: true, longTurn: true });
  const fork = writeChat(home, 'shop', sent, { at: sentAt });
  chats.push(opened, fork);
  assert.equal(tasks.started(opened.appSessionId, sent), true);
  index([opened, fork]);
  tasks.forget();
  await read(join(home, 'shop'));
  // Its chat broke off, so it is back, whole, until it is sent again or a commit names it.
  const titles = () => shown().map(({ title }) => title);
  assert.deepEqual(titles().sort(), [retry.title, `Continue “${brief.title}”`]);
  const back = shown().find(({ kind }) => kind === 'broken')?.prompt ?? '';
  assert.ok(back.startsWith(sent));
  const again = writeChat(home, 'shop', back, { at: sentAt + 1_000 });
  chats.push(again);
  assert.equal(tasks.started(again.appSessionId, back), true);
  assert.deepEqual(titles(), [retry.title]);
  index([again]);
  tasks.forget();
  await read(join(home, 'shop'));
  assert.deepEqual(titles(), [retry.title]);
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

test('an idea is noted once, waits a day, and goes when it is passed over', async (t) => {
  const home = homeFor(t);
  const chats = [
    writeChat(home, 'shop', 'Fix the cart. Maybe we should redo the   checkout some day.', {
      at: Date.now() - 2 * DAY,
    }),
    writeChat(home, 'shop', 'Also thinking about gift cards.', { at: Date.now() - 60_000 }),
    writeChat(home, 'shop', 'I want a vault. The password is hunter22.', { at: Date.now() - 1 }),
    writeChat(home, 'shop', 'A wish list would be nice.', { at: Date.now() - 3 * DAY }),
  ];
  const { tasks, shown, read, history, close } = await openSuggestions(home, 'index', chats);
  t.after(close);
  const shop = join(home, 'shop');
  tasks.suggest(chats[0].appSessionId, { title: 'Quote names in the CSV', prompt: 'Task: quote.' });

  const asked: string[] = [];
  let taskSearch: 'off' | 'daily' = 'off';
  const idea = (message: number, title: string, said: string, state = 'open') =>
    `<idea message="${String(message)}"><title>${title}</title><said>${said}</said><since>none</since><state>${state}</state></idea>`;
  const reader = new IdeaReader(
    {
      ...readerHost(chats, history),
      settings: () => ({ taskSearch }),
      ask: (_provider, { prompt }) => {
        asked.push(prompt);
        if (prompt.includes('<message')) {
          const found = [
            idea(1, 'Add a wish list', 'A wish list would be nice.'),
            idea(2, 'Redo the checkout', 'Maybe we should redo the checkout some day.'),
            idea(3, 'Add gift cards', 'thinking about gift cards'),
            idea(3, 'Sell the shop', 'I want to sell the shop'),
            idea(2, 'Fix the cart', 'Fix the cart.', 'done'),
            '<settled>Quote names in the CSV</settled>',
          ];
          return Promise.resolve({ text: found.join('\n'), tokens: 1 });
        }
        // An agent takes this one back while the model writes it up.
        tasks.withdraw(chats[0].appSessionId, 'Add a wish list');
        const text =
          '<task idea="1">I want a wish list.</task><task idea="2">I want to redo the checkout.</task>';
        return Promise.resolve({ text, tokens: 1 });
      },
    },
    tasks,
  );
  t.after(() => {
    reader.close();
  });
  await reader.look();
  assert.deepEqual(asked, []);
  taskSearch = 'daily';
  await reader.look();
  await reader.look();
  assert.equal(asked.length, 2);
  assert.ok(!asked.join().includes('hunter22'));
  await read(shop);
  assert.deepEqual(
    shown().map(({ title, saidBy, prompt }) => [title, saidBy, prompt]),
    [['Redo the checkout', 'user', 'I want to redo the checkout.']],
  );
  // The other one was said today, and the third never.
  const waiting = tasks.standing(shop).filter(({ prompt }) => !prompt);
  assert.deepEqual(
    waiting.map(({ title }) => title),
    ['Add gift cards'],
  );

  const today = Date.now();
  t.mock.timers.enable({ apis: ['Date'], now: today });
  for (let day = 0; day < 5; day += 1) {
    assert.equal(shown().length, 1);
    t.mock.timers.setTime(today + day * DAY);
    tasks.started(chats[1].appSessionId, 'Look at the shipping page');
    tasks.started(chats[1].appSessionId, 'And the footer');
  }
  assert.deepEqual(shown(), []);
});

test('a prompt an agent still works on is left for the next pass', async (t) => {
  const home = homeFor(t);
  const now = Date.now();
  const chats = [
    writeChat(home, 'shop', 'Rename the pier page.', { at: now - 2 * DAY }),
    writeChat(home, 'shop', 'Look at the footer.', { at: now - 3_000 }),
    writeChat(home, 'shop', 'Fix the cart. Maybe add coupons and vouchers.', { at: now - 2_000 }),
    writeChat(home, 'shop', 'Check the shipping page.', { at: now - 1_000 }),
  ];
  // Copied while only a subagent of the source still worked. The copy itself is at rest.
  chats.push({
    ...writeChat(home, 'shop', 'Fix the cart. Maybe add coupons and vouchers.', {
      at: now - 2_000,
    }),
    lineage: { kind: 'fork', sourceAppSessionId: chats[2].appSessionId, forkedAt: now - 900 },
  });
  const { tasks, history, close } = await openSuggestions(home, 'index', chats);
  t.after(close);
  // The first has run for so long that it holds nothing back.
  const working = [chats[0].appSessionId, chats[2].appSessionId];
  const read: string[][] = [];
  const writtenUp: string[][] = [];
  const reader = new IdeaReader(
    {
      ...readerHost(chats, history),
      settings: () => ({ taskSearch: 'daily' }),
      isChatWorking: (id) => working.includes(id),
      ask: (_provider, { prompt }) => {
        const lines = (name: string) =>
          [...prompt.matchAll(new RegExp(`^${name}: (.*)$`, 'gm'))].map(([, text]) => text);
        if (prompt.includes('<message')) read.push(lines('User'));
        else writtenUp.push(lines('Title'));
        return Promise.resolve({ text: 'NONE', tokens: 1 });
      },
    },
    tasks,
  );
  t.after(() => {
    reader.close();
  });
  t.mock.timers.enable({ apis: ['Date'], now });
  const [, { appSessionId: chat }] = chats;
  const older = ['Add coupons', 'Fix the cart', 'Add vouchers', 'Sell gift cards'];
  for (const [index, title] of older.entries())
    tasks.addIdea(join(home, 'shop'), { title, said: title, saidAt: now - 9 * DAY + index, chat });
  await reader.look();
  assert.deepEqual(read, [['Rename the pier page.', 'Look at the footer.']]);
  // Nor is an older idea written up that the unfinished prompt names. It takes no other's place.
  assert.deepEqual(writtenUp, [['Sell gift cards']]);

  // Nothing happened there since, and no idea waits.
  for (const title of older) tasks.withdraw(chat, title);
  t.mock.timers.tick(DAY);
  await reader.look();
  assert.deepEqual(read[1], [
    'Fix the cart. Maybe add coupons and vouchers.',
    'Check the shipping page.',
  ]);
});

test('an idea the user starts on while the reader asks is not written up', async (t) => {
  const home = homeFor(t);
  const shop = join(home, 'shop');
  const chats = [writeChat(home, 'shop', 'Look at the footer.')];
  const { tasks, history, index, close } = await openSuggestions(home, 'index', chats);
  t.after(close);
  const start = (prompt: string) => {
    const chat = writeChat(home, 'shop', prompt, { at: Date.now() });
    chats.push(chat);
    index([chat]);
  };
  const [{ appSessionId: chat }] = chats;
  for (const title of ['Add vouchers', 'Sell gift cards', 'Print receipts'])
    tasks.addIdea(shop, { title, said: title, saidAt: Date.now() - 3 * DAY, chat });
  const reader = new IdeaReader(
    {
      ...readerHost(chats, history),
      settings: () => ({ taskSearch: 'daily' }),
      ask: (_provider, { prompt }) => {
        if (prompt.includes('<message')) {
          start('Please add the vouchers.');
          return Promise.resolve({ text: 'NONE', tokens: 1 });
        }
        start('Sell gift cards in the shop.');
        const titles = [...prompt.matchAll(/^Title: (.*)$/gm)].map(([, title]) => title);
        const text = titles.map((title, at) => `<task idea="${String(at + 1)}">${title}</task>`);
        return Promise.resolve({ text: text.join(''), tokens: 1 });
      },
    },
    tasks,
  );
  t.after(() => {
    reader.close();
  });
  await reader.look();
  const writtenUp = tasks.standing(shop).filter(({ prompt }) => prompt);
  assert.deepEqual(
    writtenUp.map(({ title }) => title),
    ['Print receipts'],
  );
});

const readerHost = (
  chats: SessionSummary[],
  history: ReturnType<IdeaReaderHost['history']>,
): Omit<IdeaReaderHost, 'settings' | 'ask'> => ({
  asks: () => ({ provider: 'claude' }),
  wants: () => true,
  history: () => history,
  whenHistoryKnown: async () => undefined,
  liveSessionFile: () => undefined,
  chats: () => chats,
  organization: () => undefined,
  isOwnChat: () => true,
  isChatWorking: () => false,
  isAutomationRun: () => Promise.resolve(false),
  pullRequests: () => [],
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
  { at = Date.now() - DAY, failed = false, longTurn = false } = {},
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
    // More than is read from the end of a transcript.
    ...(longTurn ? [{ type: 'tool_output', text: 'x'.repeat(600 * 1024) }] : []),
    ...(failed ? [{ type: 'agent_turn_outcome', reason: 'error' }] : []),
  ];
  writeFileSync(
    join(sessions, `${id}.jsonl`),
    lines.map((line) => `${JSON.stringify(line)}\n`).join(''),
  );
  return { appSessionId: id, title: prompt, cwd, role: 'primary', updatedAt: at } as SessionSummary;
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
    changed: () => undefined,
  });
  return {
    tasks,
    history: { typedMessages: (wanted: TypedPromptsOf[]) => history.typedMessages(wanted) },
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
