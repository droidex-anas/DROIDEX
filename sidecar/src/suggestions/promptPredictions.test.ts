import assert from 'node:assert/strict';
import test from 'node:test';
import { PromptPredictions, type Guess } from './promptPredictions.js';

function chat({ isInFront }: { isInFront: boolean }) {
  const published: (readonly string[])[] = [];
  const asked: {
    signal: AbortSignal;
    answer: (prediction?: Awaited<ReturnType<Guess>>) => void;
  }[] = [];
  const guess: Guess = (signal) =>
    new Promise((answer) => {
      asked.push({ signal, answer });
    });
  const state = { isInFront };
  const predictions = new PromptPredictions({
    inFront: () => (state.isInFront ? ['chat'] : []),
    readBack: () => guess,
    publish: (_chat, predictions) => published.push(predictions),
    ended: () => undefined,
  });
  return { published, asked, state, predictions, guess };
}

test('a prediction reaches the chat only while its turn is still the last one', async () => {
  const { published, asked, predictions, guess } = chat({ isInFront: true });

  const late = predictions.turnAnswered('chat', guess);
  predictions.drop('chat');
  assert.equal(asked[0].signal.aborted, true);
  asked[0].answer(['Fix it.']);
  await late;
  assert.deepEqual(published, [], 'a guess about an earlier turn never shows');

  const shown = predictions.turnAnswered('chat', guess);
  asked[1].answer(['Run the tests.', 'Leave it.']);
  await shown;
  predictions.drop('chat');
  assert.deepEqual(published, [['Run the tests.', 'Leave it.'], []]);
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
  asked[0].answer(['Run the tests.']);
  await new Promise(setImmediate);
  goTo(true);
  t.mock.timers.tick(1_000);
  assert.equal(asked.length, 1, 'leaving before the guess arrives does not ask twice');
  assert.deepEqual(published, [['Run the tests.']]);
});
