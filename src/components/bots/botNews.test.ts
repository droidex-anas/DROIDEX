import assert from 'node:assert/strict';
import test from 'node:test';
import type { BotDecisionView, BotHomeMessage } from '@droidex/protocol';
import { bot } from '../../features/bot/bot';
import { makeDecision, makeSnapshot } from '../../features/bot/client.test-fixtures';
import { newsSince } from './botNews';

const at = (homeMessages: BotHomeMessage[], decisions: BotDecisionView[] = []) => ({
  ...bot.getState(),
  homeLoaded: true,
  snapshot: makeSnapshot({ decisions }),
  homeMessages,
});
const said: BotHomeMessage = {
  kind: 'bot',
  id: 'said',
  at: 1,
  text: 'The **login fix** is ready.',
  segment: 'home-1',
};
const stopped: BotHomeMessage = { kind: 'notice', id: 'stopped', at: 2, text: 'It stopped.' };

test('its text, its trouble and its question are news once', () => {
  const quiet = at([]);
  assert.deepEqual(newsSince(quiet, at([said])), {
    body: 'The login fix is ready.',
    needsYou: false,
  });
  assert.equal(newsSince(at([said]), at([said])), null);
  assert.equal(newsSince(at([said]), at([said, stopped]))?.body, 'It stopped.');

  const question = makeDecision({
    subject: { kind: 'user-choice', question: 'Merge it today?', options: ['Yes', 'No'] },
  });
  assert.deepEqual(newsSince(at([said]), at([said], [question])), {
    body: 'Merge it today?',
    needsYou: true,
  });
  assert.equal(newsSince(at([said], [question]), at([said], [question])), null);
  // It still waits, so what the bot says next must not let its card go.
  assert.equal(newsSince(at([said], [question]), at([said, stopped], [question]))?.needsYou, true);
});

test('what was there when it loads, and what you changed yourself, are not news', () => {
  assert.equal(newsSince({ ...at([]), homeLoaded: false }, at([said])), null);
  assert.equal(newsSince(at([]), at([{ ...stopped, newSetting: true }])), null);
});
