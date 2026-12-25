import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import type { SessionSummary } from '@droidex/protocol';
import type { TypedMessage } from '../../library/learnedMemories.js';
import type { ProviderQuestion } from '../../providers/session.js';
import { promptHash } from '../tasks/typedMessages.js';
import { HabitLearner } from './HabitLearner.js';
import { HabitsFile } from './HabitsFile.js';
import { habitsIn } from './habitQuestion.js';

test('a habit needs two moments, still holds, and names nothing', () => {
  const answer = [
    '<habit moments="2, 4" against="">They ask for the tests before a commit.</habit>',
    '<habit moments="3, 3, 99" against="">They like teal.</habit>',
    '<habit moments="1, 2" against="5, 6">They push to main.</habit>',
    '<habit moments="1, 4" against="">They answer 8443 when asked for a port.</habit>',
  ].join('\n');
  assert.deepEqual(habitsIn(answer, 6), ['They ask for the tests before a commit.']);
});

test('habits come only from what the user typed where it may be read', async (t) => {
  const chat = (appSessionId: string, provider: string, cwd: string) =>
    ({ appSessionId, provider, cwd, updatedAt: Date.now() }) as SessionSummary;
  const chats = [
    chat('mine', 'claude', '/repo'),
    chat('skipped', 'claude', '/skipped'),
    chat('codex', 'codex', '/repo'),
  ];
  // As few as it learns from, the last two in the same words right after each other.
  const words = Array.from({ length: 10 }, (_, place) => `typed ${String(Math.min(place, 8))}`);
  const said: TypedMessage[] = words.map((text, place) => ({
    appSessionId: 'mine',
    prompt: promptHash(text),
    text,
    before: 'Shall I commit?',
    ts: Date.now() + place,
  }));
  // Taken with Tab, and the same words as something typed long before.
  said.push({ ...said[0], text: 'a guess', prompt: promptHash('a guess') });
  said.push({ ...said[0], text: 'an old copy', ts: 1 });
  const read: string[] = [];
  const asked: ProviderQuestion[] = [];
  const line = 'They ask for the tests before a commit.';
  const path = join(mkdtempSync(join(tmpdir(), 'habits-')), 'habits.json');
  const learner = new HabitLearner(
    {
      isOn: () => true,
      mayRead: (cwd) => cwd !== '/skipped',
      changed: () => undefined,
      asks: () => ({ provider: 'claude' }),
      isAgentWorking: () => false,
      whenHistoryKnown: () => Promise.resolve(),
      chats: () => chats,
      organization: () => undefined,
      isOwnChat: () => true,
      liveSessionFile: () => undefined,
      history: () => ({
        typedMessages: (wanted) => {
          read.push(...wanted.map(({ appSessionId }) => appSessionId));
          return Promise.resolve({ messages: said, pending: false });
        },
      }),
      ask: (_provider, question) => {
        asked.push(question);
        return Promise.resolve({ text: `<habit moments="1, 2">${line}</habit>`, tokens: 1 });
      },
    },
    'wording',
    new HabitsFile(path),
  );
  t.after(() => {
    learner.close();
  });
  for (const { appSessionId } of chats) for (const text of words) learner.typed(appSessionId, text);

  await learner.look();
  assert.deepEqual(read, ['mine']);
  assert.match(asked[0].prompt, /typed 8/);
  assert.doesNotMatch(asked[0].prompt, /a guess|an old copy/);
  assert.deepEqual(learner.habits, [line]);

  await learner.look();
  assert.equal(asked.length, 1, 'at most once a day');

  learner.forgetSources();
  assert.deepEqual(learner.habits, [], 'a line may come from the folder now skipped');
});
