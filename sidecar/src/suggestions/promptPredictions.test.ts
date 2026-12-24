import assert from 'node:assert/strict';
import test from 'node:test';
import type { PromptPrediction } from '@droidex/protocol';
import { PromptPredictions, type Guess } from './promptPredictions.js';

function chat() {
  const published: (string | null)[] = [];
  const asked: { signal: AbortSignal; answer: (prediction?: PromptPrediction) => void }[] = [];
  const state = { wanted: true };
  const predictions = new PromptPredictions({
    wanted: () => state.wanted,
    publish: (_chat, prediction) => published.push(prediction?.text ?? null),
  });
  const guess: Guess = (signal) =>
    new Promise((answer) => {
      asked.push({ signal, answer });
    });
  return { published, asked, state, predictions, guess };
}

test('a prediction reaches the chat only while its turn is still the last one', async () => {
  const { published, asked, state, predictions, guess } = chat();

  const late = predictions.turnAnswered('chat', guess);
  predictions.drop('chat');
  assert.equal(asked[0].signal.aborted, true);
  asked[0].answer({ turnId: 'turn-1', text: 'Fix it.' });
  await late;
  assert.deepEqual(published, [], 'a guess about an earlier turn never shows');

  const shown = predictions.turnAnswered('chat', guess);
  asked[1].answer({ turnId: 'turn-2', text: ' Run the tests. ' });
  await shown;
  predictions.dropUnwanted();
  assert.deepEqual(published, ['Run the tests.']);

  state.wanted = false;
  predictions.dropUnwanted();
  assert.deepEqual(published, ['Run the tests.', null], 'leaving the chat takes it back');

  await predictions.turnAnswered('chat', guess);
  assert.equal(asked.length, 2, 'no request is made for a chat that wants none');
});
