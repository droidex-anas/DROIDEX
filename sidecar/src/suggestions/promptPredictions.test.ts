import assert from 'node:assert/strict';
import test from 'node:test';
import { PromptPredictions, type Guess } from './promptPredictions.js';

function chat({ isInFront }: { isInFront: boolean }) {
  const published: (string | null)[] = [];
  const asked: {
    signal: AbortSignal;
    answer: (prediction?: Awaited<ReturnType<Guess>>) => void;
  }[] = [];
  const ended: string[] = [];
  const guess: Guess = (signal) =>
    new Promise((answer) => {
      asked.push({ signal, answer });
    });
  const state = { isInFront };
  const predictions = new PromptPredictions({
    inFront: () => (state.isInFront ? ['chat'] : []),
    readBack: () => guess,
    publish: (_chat, prediction) => published.push(prediction),
    ended: ({ outcome }) => ended.push(outcome),
  });
  return { published, asked, ended, state, predictions, guess };
}

test('a prediction reaches the chat only while its turn is still the last one', async () => {
  const { published, asked, predictions, guess } = chat({ isInFront: true });

  const late = predictions.turnAnswered('chat', guess);
  predictions.drop('chat');
  assert.equal(asked[0].signal.aborted, true);
  asked[0].answer('Fix it.');
  await late;
  assert.deepEqual(published, [], 'a guess about an earlier turn never shows');

  const shown = predictions.turnAnswered('chat', guess);
  asked[1].answer(' Run the tests. ');
  await shown;
  predictions.drop('chat');
  assert.deepEqual(published, ['Run the tests.', null]);
});

test('a reply nobody saw is asked about once, when the user comes to its chat', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { published, asked, state, predictions, guess } = chat({ isInFront: false });
  await predictions.turnAnswered('chat', guess);
  assert.equal(asked.length, 0, 'a reply in the background costs nothing');

  const goTo = (isInFront: boolean) => {
    state.isInFront = isInFront;
    predictions.inFrontChanged();
  };
  goTo(true);
  t.mock.timers.tick(100);
  goTo(false);
  t.mock.timers.tick(1_000);
  assert.equal(asked.length, 0, 'nor does passing over the chat');

  goTo(true);
  t.mock.timers.tick(1_000);
  goTo(false);
  asked[0].answer('Run the tests.');
  await new Promise(setImmediate);
  goTo(true);
  t.mock.timers.tick(1_000);
  assert.equal(asked.length, 1, 'leaving before the guess arrives does not ask twice');
  assert.deepEqual(published, ['Run the tests.']);
});

test('a reply from before the app started or a setting changed is asked about once', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { published, asked, predictions } = chat({ isInFront: true });
  const comeBack = async () => {
    predictions.inFrontChanged();
    t.mock.timers.tick(1_000);
    asked.at(-1)?.answer('Run the tests.');
    await new Promise(setImmediate);
  };
  await comeBack();
  await comeBack();
  assert.equal(asked.length, 1);

  predictions.startOver();
  await comeBack();
  assert.deepEqual(published, ['Run the tests.', null, 'Run the tests.']);

  predictions.drop('chat');
  predictions.startOver();
  await comeBack();
  assert.equal(asked.length, 2, 'one the user dismissed stays away');
});

test('each guess ends as what happened to it', async (t) => {
  // Aborted by hand: a mocked clock does not reach AbortSignal.timeout.
  const timeout = new AbortController();
  t.mock.method(AbortSignal, 'timeout', () => timeout.signal);
  const { published, asked, ended, predictions, guess } = chat({ isInFront: true });
  const answers = [undefined, 'Run it. '.repeat(30), { outcome: 'failed' as const }, 'Run it.'];
  for (const [index, answer] of answers.entries()) {
    const turn = predictions.turnAnswered('chat', guess);
    asked[index].answer(answer);
    await turn;
  }
  const overtaken = predictions.turnAnswered('chat', guess);
  predictions.drop('chat');
  asked[4].answer('Run it.');
  await overtaken;
  const late = predictions.turnAnswered('chat', guess);
  timeout.abort();
  asked[5].answer('Run it.');
  await late;
  assert.deepEqual(ended, ['nothing', 'tooLong', 'failed', 'shown', 'dropped', 'late']);
  assert.deepEqual(published, ['Run it.', null], 'only the one that was shown is taken back');
});
