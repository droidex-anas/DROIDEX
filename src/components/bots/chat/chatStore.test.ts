import assert from 'node:assert/strict';
import { afterEach, beforeEach, mock, test } from 'node:test';
import {
  botChatSnapshot,
  loadSampleDay,
  pickChoice,
  sendBotEvent,
  sendChip,
  sendText,
  startOver,
} from './chatStore';

beforeEach(() => {
  mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  startOver();
});

afterEach(() => {
  mock.timers.reset();
});

/** Lets the bot finish everything it has queued. */
function drain() {
  for (let step = 0; step < 300; step += 1) mock.timers.tick(100);
}

function choice(prompt: string) {
  const item = botChatSnapshot().items.find(
    (candidate) => candidate.kind === 'choice' && candidate.prompt === prompt,
  );
  assert.ok(item?.kind === 'choice', `no question "${prompt}"`);
  return item;
}

function yourText(text: string) {
  const item = botChatSnapshot().items.find(
    (candidate) => candidate.kind === 'text' && candidate.from === 'you' && candidate.text === text,
  );
  assert.ok(item, `no text "${text}"`);
  return item;
}

function meetUpToName() {
  sendBotEvent({ type: 'wake' });
  drain();
  pickChoice(choice('First, do you like how I look?').id, 'Keep this look');
}

test('typing the name before tapping an answer closes the name question', () => {
  meetUpToName();
  sendText('Atlas');
  drain();
  assert.notEqual(choice('What should I go by?').picked, null);
  assert.equal(botChatSnapshot().name, 'Atlas');
});

test('the bot reacts to the text it read, not to a later one', () => {
  meetUpToName();
  drain();
  pickChoice(choice('What should I go by?').id, 'Something else');
  drain();
  sendText('Atlas');
  sendText('Thanks');
  drain();
  assert.deepEqual(yourText('Atlas').tapbacks, [{ from: 'bot', tapback: '❤️' }]);
  assert.equal(yourText('Thanks').tapbacks, undefined);
});

test('a suggestion sends once, however fast it is pressed', () => {
  loadSampleDay();
  sendText('hello');
  drain();
  const chip = 'Plan my day';
  sendChip(chip);
  sendChip(chip);
  drain();
  const sent = botChatSnapshot().items.filter(
    (item) => item.kind === 'text' && item.from === 'you' && item.text === chip,
  );
  assert.equal(sent.length, 1);
});
