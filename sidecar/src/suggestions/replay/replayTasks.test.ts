import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test, { type TestContext } from 'node:test';
import type { SessionSummary } from '@droidex/protocol';
import { HistoryIndex, SESSION_INDEX_FILENAME } from '../../history.js';
import { HistoryIndexDatabase } from '../../historyIndexDatabase.js';
import { sqliteFts5UnavailableSkipReason } from '../../historySearchSchema.js';
import { persistTestSummaries } from '../../testing/historyPersistenceFixture.js';
import { openPastHistory } from './pastChats.js';
import { replayTasks } from './replayTasks.js';

const MINUTE = 60 * 1_000;
const DAY = 24 * 60 * MINUTE;

interface MadeUpChat {
  daysAgo: number;
  folder: string;
  provider: SessionSummary['provider'];
  /** The user speaks first, and every other time. */
  says: string[];
  /** The same chat, gone on with after others were opened. */
  goesOn?: { daysAgo: number; says: string[] };
  /** What the new chat screen should have shown just before. */
  expected: string[];
}

const CHATS: MadeUpChat[] = [
  {
    daysAgo: 20,
    folder: 'harbour',
    provider: 'claude',
    says: [
      'Fix pairing on the phone',
      'Pairing works.\n\nPairing retry and cancel recovery are deferred.',
    ],
    expected: [],
  },
  {
    daysAgo: 19,
    folder: 'harbour',
    provider: 'codex',
    says: ['Can you do the pairing retry?', 'Pairing retry is done and covered by a test.'],
    expected: ['Pairing retry and cancel recovery'],
  },
  {
    daysAgo: 18,
    folder: 'harbour',
    provider: 'droid',
    says: [
      'We still need to print the monthly tide table.',
      'I can start on that now.',
      'actually never mind',
      'Fine.',
    ],
    expected: ['Finish pairing cancel recovery'],
  },
  {
    daysAgo: 17,
    folder: 'harbour',
    provider: 'claude',
    says: ['We still need to rate limit the login endpoint.', 'Noted.'],
    // The chat opened in between cannot have known.
    goesOn: {
      daysAgo: 15,
      says: ['Go ahead', 'The login endpoint rate limit is implemented.'],
    },
    expected: ['Finish pairing cancel recovery'],
  },
  {
    daysAgo: 16,
    folder: 'harbour',
    provider: 'codex',
    says: ['Look at the map colours', 'They match.'],
    expected: ['Rate limit the login endpoint', 'Finish pairing cancel recovery'],
  },
  {
    daysAgo: 15,
    folder: 'garden',
    provider: 'droid',
    says: ['We still need to resize the cover images.', 'Noted.'],
    expected: [],
  },
  {
    daysAgo: 14,
    folder: 'harbour',
    provider: 'claude',
    says: ['Check the ferry times', 'They are right.'],
    expected: ['Finish pairing cancel recovery'],
  },
  {
    daysAgo: 12,
    folder: 'harbour',
    provider: 'codex',
    says: ['Rename the pier page', 'Renamed.'],
    expected: [],
  },
];
const COMMITS = [
  { daysAgo: 13, text: 'Recover from a cancelled pairing: pairing cancel recovery' },
];

test(
  'a replay shows each new chat only what was open and known when it began',
  { skip: sqliteFts5UnavailableSkipReason() },
  async (t) => {
    const home = scratchHome(t);
    const now = Date.now();
    await writeHistory(home, now);
    const history = openPastHistory(join(home, '.factory', 'droidex'));
    t.after(() => {
      history.db.close();
    });
    assert.throws(() => history.db.exec('DELETE FROM search.history_search_state'), /readonly/);

    const opened = await replayTasks(history, now - 30 * DAY, (workspace) =>
      Promise.resolve(
        workspace.endsWith('harbour')
          ? COMMITS.map(({ daysAgo, text }) => ({ ts: now - daysAgo * DAY, text }))
          : [],
      ),
    );

    const titles = (tasks: { title: string }[]) => tasks.map(({ title }) => title);
    assert.deepEqual(
      opened.map(({ tasks }) => titles(tasks)),
      CHATS.map(({ expected }) => expected),
    );
    assert.deepEqual(
      opened.map(({ askedNext }) => askedNext.length),
      CHATS.map(({ says }) => (says[0].includes('pairing retry') ? 1 : 0)),
    );
    assert.deepEqual(
      opened.flatMap(({ maybeFinished }) => titles(maybeFinished)),
      [],
    );
  },
);

function scratchHome(t: TestContext): string {
  const home = mkdtempSync(join(tmpdir(), 'droidex-replay-'));
  const previous = process.env.HOME;
  process.env.HOME = home;
  t.after(() => {
    process.env.HOME = previous;
    rmSync(home, { recursive: true, force: true });
  });
  return home;
}

/** Stores the chats as DROIDEX does, and lets the real index read them. */
async function writeHistory(home: string, now: number): Promise<void> {
  const sessions = join(home, '.factory', 'sessions');
  const directory = join(home, '.factory', 'droidex');
  mkdirSync(sessions, { recursive: true });
  mkdirSync(directory, { recursive: true });
  const summaries = CHATS.map(
    ({ daysAgo, folder, provider, says, goesOn }, index): SessionSummary => {
      const id = `chat-${String(index + 1)}`;
      const cwd = join(home, folder);
      const startedAt = now - daysAgo * DAY;
      mkdirSync(cwd, { recursive: true });
      const messages = [{ daysAgo, says }, ...(goesOn ? [goesOn] : [])].flatMap((sitting) =>
        sitting.says.map((text, turn) => ({
          type: 'message',
          id: `${id}-${String(sitting.daysAgo)}-${String(turn)}`,
          timestamp: new Date(now - sitting.daysAgo * DAY + turn * MINUTE).toISOString(),
          message: {
            role: turn % 2 === 0 ? 'user' : 'assistant',
            content: [{ type: 'text', text }],
          },
        })),
      );
      const lines = [
        { type: 'session_start', cwd, sessionTitle: id, settings: { interactionMode: 'auto' } },
        ...messages,
      ];
      writeFileSync(
        join(sessions, `${id}.jsonl`),
        lines.map((line) => `${JSON.stringify(line)}\n`).join(''),
      );
      return {
        appSessionId: `app-${id}`,
        providerSessionId: id,
        provider,
        sessionPurpose: 'chat',
        interactionMode: 'auto',
        role: 'primary',
        title: id,
        goal: says[0],
        cwd,
        autonomy: 'low',
        phase: 'completed',
        features: [],
        tokensIn: 0,
        tokensOut: 0,
        contextTokens: 0,
        createdAt: startedAt,
        updatedAt: now - (goesOn ?? { daysAgo }).daysAgo * DAY + MINUTE,
      };
    },
  );
  const canonical = join(directory, SESSION_INDEX_FILENAME);
  const db = new DatabaseSync(canonical);
  HistoryIndex.initializeOrValidateHistorySchema(db);
  db.close();
  persistTestSummaries(summaries);

  const index = new HistoryIndexDatabase(canonical);
  index.reconcileSessionFiles();
  const chats = summaries.map(({ appSessionId, title }) => ({
    appSessionId,
    title,
    mayNameTasks: false,
  }));
  while ((await index.openTasks({ now, chats, chatsOpened: [], commits: [] })).pending);
  await index.close();
}
