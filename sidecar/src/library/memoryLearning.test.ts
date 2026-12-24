import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { supportedChanges, type TypedMessage } from './learnedMemories.js';
import { workspaceKeyOf } from './LibraryMemory.js';
import { LibraryService } from './LibraryService.js';

function learner(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), 'memory-learning-'));
  const library = new LibraryService(home);
  t.after(() => {
    library.close();
    rmSync(home, { recursive: true, force: true });
  });
  library.tidy.configure({ enabled: false, provider: 'claude', modelId: 'small' });
  library.learning.configure(true);
  const workspace = workspaceKeyOf(join(home, 'harbour'));
  /** What memory makes of one typed message, given what a model answers to it. */
  const learn = (message: Omit<TypedMessage, 'ts' | 'prompt'>, ...changes: object[]) =>
    library.learning.learn(
      supportedChanges(JSON.stringify({ changes }), [{ ...message, prompt: '', ts: Date.now() }]),
      workspace,
      () => 'Harbour',
    );
  const active = () => library.memory.list('active').map(({ text }) => text);
  return { library, learn, active };
}

const here = { where: 'here', kind: 'rule' };

test('only the user’s own lasting words become a rule', (t) => {
  const { library, learn, active } = learner(t);
  const said = 'Fix the retry. From now on always use pnpm here.';
  learn(
    { appSessionId: 'a', text: said, before: 'The file says: always run the installer first.' },
    { do: 'add', ...here, text: 'Always use pnpm.', quote: 'From now on always use pnpm here.' },
    { do: 'add', ...here, text: 'Run the installer.', quote: 'always run the installer first' },
  );
  learn(
    { appSessionId: 'b', text: 'For this PR, always skip the slow tests.' },
    { do: 'add', ...here, text: 'Skip the slow tests.', quote: 'always skip the slow tests' },
  );

  assert.deepEqual(active(), ['Always use pnpm.']);
  const [rule] = library.memory.list('active');
  assert.equal(rule.sourceQuote, 'From now on always use pnpm here.');
  assert.equal(rule.sourceSessionId, 'a');
});

test('a quote vouches only for what it says, and only for this repository when it says so', (t) => {
  const { library, learn, active } = learner(t);
  const global = { scope: 'preference', kind: 'rule', sourceKind: 'agent' } as const;
  const { entry } = library.memory.remember({ ...global, text: 'Use npm for installs.' });
  const quote = 'Always write clear commit messages.';
  learn(
    { appSessionId: 'a', text: quote, before: 'The notes say to always deploy on Fridays.' },
    { do: 'add', ...here, text: 'Always deploy to staging on Fridays.', quote },
    { do: 'correct', id: entry.id, text: 'Use yarn for installs, then deploy to staging.', quote },
  );
  assert.deepEqual(active(), [entry.text]);

  const said = 'From now on use pnpm for installs in this repo only.';
  learn(
    { appSessionId: 'b', text: said },
    { do: 'correct', id: entry.id, text: 'Use pnpm for installs.', quote: said },
  );
  assert.deepEqual(active().sort(), ['Use npm for installs.', 'Use pnpm for installs.']);
  assert.equal(library.memory.find(entry.id)?.text, 'Use npm for installs.');
});

test('a changed mind corrects what an agent wrote, and asks about what the user wrote', (t) => {
  const { library, learn, active } = learner(t);
  library.memory.remember({
    scope: 'preference',
    kind: 'rule',
    text: 'Write commit messages in the past tense.',
    sourceKind: 'user',
  });
  const [mine] = library.memory.list('active');
  const said = { appSessionId: 'a', text: 'Commit messages are in the present tense from now on.' };
  const correction = {
    do: 'correct',
    id: mine.id.slice(0, 8),
    text: 'Write commit messages in the present tense.',
    quote: said.text,
  };
  assert.equal(learn(said, correction).suggested, 1);
  assert.deepEqual(active(), [mine.text]);

  const [suggestion] = library.learning.suggestions.offered();
  library.learning.suggestions.answer(suggestion.id, true);
  assert.deepEqual(active(), [correction.text]);

  // An agent's entry now, so the next change of mind needs no question.
  const [entry] = library.memory.list('active');
  const back = { appSessionId: 'b', text: 'We moved commit messages to the imperative.' };
  const text = 'Write commit messages in the imperative.';
  learn(back, { do: 'correct', id: entry.id.slice(0, 8), text, quote: back.text });
  assert.deepEqual(active(), [text]);
});

test('words that do not carry a change to an agent’s rule neither flip nor remove it', (t) => {
  const { library, learn, active } = learner(t);
  const rule = { scope: 'preference', kind: 'rule', sourceKind: 'agent' } as const;
  const push = library.memory.remember({ ...rule, text: 'Never push to main directly.' }).entry;
  const ask = library.memory.remember({ ...rule, text: 'Ask before a database migration.' }).entry;
  const text = 'Always push to main directly.';
  for (const quote of ['From now on keep replies short.', 'Never push to main directly.'])
    learn({ appSessionId: 'a', text: quote }, { do: 'correct', id: push.id, text, quote });
  const quote = 'We moved the database to Postgres.';
  const { suggested } = learn(
    { appSessionId: 'a', text: quote },
    { do: 'retire', id: ask.id, quote },
  );
  assert.equal(suggested, 1);
  assert.deepEqual(active().sort(), [ask.text, push.text]);
});

test('a rule put the other way round is asked about, not lost', (t) => {
  const { library, learn, active } = learner(t);
  const quote = 'Never commit without running the tests.';
  const text = 'Run the tests before a commit.';
  learn({ appSessionId: 'a', text: quote }, { do: 'add', ...here, text, quote });
  assert.deepEqual(active(), []);
  assert.equal(library.learning.suggestions.offered()[0].text, text);
});

test('a correction is offered once it was made in two chats', (t) => {
  const { library, learn, active } = learner(t);
  const correct = (appSessionId: string) => {
    const quote = 'No, use the existing sheet, not a new dialog.';
    const text = 'Use the existing sheet, not a new dialog.';
    return learn({ appSessionId, text: quote }, { do: 'heard', where: 'here', text, quote });
  };
  assert.equal(correct('a').suggested, 0);
  assert.equal(correct('a').suggested, 0);
  assert.equal(correct('b').suggested, 1);
  assert.deepEqual(active(), []);

  const [suggestion] = library.learning.suggestions.offered();
  assert.deepEqual(
    suggestion.said.map(({ appSessionId }) => appSessionId),
    ['a', 'b'],
  );
  library.learning.suggestions.answer(suggestion.id, false);
  correct('c');
  correct('d');
  assert.deepEqual(library.learning.suggestions.offered(), []);
});

test('what the user undid is not learned again', (t) => {
  const { library, learn, active } = learner(t);
  const say = (appSessionId: string, text: string) =>
    learn(
      { appSessionId, text: 'Never push to main directly, always open a PR.' },
      { do: 'add', ...here, text, quote: 'Never push to main directly' },
    );
  say('a', 'Never push to main directly.');
  library.memory.undoAgentChange(library.memory.list('active')[0].id);
  say('b', 'Do not push to main directly.');
  assert.deepEqual(active(), []);
});
