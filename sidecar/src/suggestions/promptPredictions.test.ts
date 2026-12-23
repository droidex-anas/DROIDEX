import assert from 'node:assert/strict';
import test from 'node:test';
import type { PromptPrediction } from '@droidex/protocol';
import type { ProviderSession } from '../providers/session.js';
import { PromptPredictions } from './promptPredictions.js';

function chat() {
  const published: (string | null)[] = [];
  const asked: { signal: AbortSignal; answer: (prediction?: PromptPrediction) => void }[] = [];
  const state = { wanted: true };
  const predictions = new PromptPredictions({
    wanted: () => state.wanted,
    publish: (_chat, prediction) => published.push(prediction?.text ?? null),
  });
  const session = {
    predictNext: (signal: AbortSignal) =>
      new Promise<PromptPrediction | undefined>((answer) => {
        asked.push({ signal, answer });
      }),
  } as ProviderSession;
  return { published, asked, state, predictions, session };
}

test('a prediction reaches the chat only while its turn is still the last one', async () => {
  const { published, asked, state, predictions, session } = chat();

  const late = predictions.turnAnswered('chat', session);
  predictions.drop('chat');
  assert.equal(asked[0].signal.aborted, true);
  asked[0].answer({ turnId: 'turn-1', text: 'Fix it.' });
  await late;
  assert.deepEqual(published, [], 'a guess about an earlier turn never shows');

  const shown = predictions.turnAnswered('chat', session);
  asked[1].answer({ turnId: 'turn-2', text: ' Run the tests. ' });
  await shown;
  predictions.dropUnwanted();
  assert.deepEqual(published, ['Run the tests.']);

  state.wanted = false;
  predictions.dropUnwanted();
  assert.deepEqual(published, ['Run the tests.', null], 'leaving the chat takes it back');

  await predictions.turnAnswered('chat', session);
  assert.equal(asked.length, 2, 'no request is made for a chat that wants none');
});
