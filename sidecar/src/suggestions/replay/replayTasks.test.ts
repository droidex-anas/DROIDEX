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
  /** When its last turn stopped on an error. */
  failedDaysAgo?: number;
  /** What the new chat screen should have shown just before. */
  expected: string[];
}

const CHATS: MadeUpChat[] = [
  {
    daysAgo: 17,
    folder: 'harbour',
    provider: 'claude',
    says: ['Rate limit the login endpoint'],
    failedDaysAgo: 16.9,
    expected: [],
  },
  {
    daysAgo: 16,
    folder: 'harbour',
    provider: 'codex',
    says: ['Look at the map colours', 'They match.'],
    // The chat opened in between cannot have known.
    goesOn: {
      daysAgo: 14.5,
      says: ['And the login?', 'The login endpoint rate limit is implemented.'],
    },
    expected: ['Continue “Rate limit the login endpoint”'],
  },
  {
    daysAgo: 15,
    folder: 'garden',
    provider: 'droid',
    says: ['Resize the cover images'],
    failedDaysAgo: 14.9,
    expected: [],
  },
  {
    daysAgo: 14.7,
    folder: 'harbour',
    provider: 'droid',
    says: ['Print the tide table', 'Printed.'],
    expected: ['Continue “Rate limit the login endpoint”'],
  },
  {
    daysAgo: 14,
    folder: 'harbour',
    provider: 'claude',
    says: ['Check the ferry times', 'They are right.'],
    expected: [],
  },
  {
    daysAgo: 12,
    folder: 'harbour',
    provider: 'codex',
    says: ['Rename the pier page', 'Renamed.'],
    expected: [],
  },
  {
    daysAgo: 11,
    folder: 'harbour',
    provider: 'codex',
    says: ['Draw the anchor chart'],
    failedDaysAgo: 9,
    expected: [],
  },
  {
    daysAgo: 10,
    folder: 'harbour',
    provider: 'droid',
    says: ['Look up the buoy colours', 'Red and green.'],
    // The anchor chart was still being drawn.
    expected: [],
  },
  {
    daysAgo: 8,
    folder: 'harbour',
    provider: 'claude',
    says: ['Read app-chat-7 and finish it', 'The chart is there.'],
    expected: ['Continue “Draw the anchor chart”'],
  },
  {
    daysAgo: 7,
    folder: 'harbour',
    provider: 'claude',
    says: ['Check the lighthouse', 'It is lit.'],
    expected: [],
  },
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

    const opened = await replayTasks(history, now - 30 * DAY, () => Promise.resolve([]));

    const titles = (tasks: { title: string }[]) => tasks.map(({ title }) => title);
    assert.deepEqual(
      opened.map(({ tasks }) => titles(tasks)),
      CHATS.map(({ expected }) => expected),
    );
    assert.deepEqual(
      opened.map(({ askedNext }) => askedNext.length),
      CHATS.map(({ says }) => (/app-chat-7/.test(says[0]) ? 1 : 0)),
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
    ({ daysAgo, folder, provider, says, goesOn, failedDaysAgo }, index): SessionSummary => {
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
        {
          type: 'session_start',
          cwd,
          sessionTitle: says[0],
          settings: { interactionMode: 'auto' },
        },
        ...messages,
        ...(failedDaysAgo === undefined
          ? []
          : [
              {
                type: 'error',
                id: `${id}-error`,
                timestamp: new Date(now - failedDaysAgo * DAY).toISOString(),
                text: 'Connection lost',
              },
            ]),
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
        title: says[0],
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
    isOwn: true,
    mayNameTasks: false,
  }));
  while ((await index.openTasks({ now, chats, commits: [], written: [] })).pending);
  await index.close();
}
