import assert from 'node:assert/strict';
import { afterEach, beforeEach, mock, test } from 'node:test';
import {
  botChatSnapshot,
  loadSampleDay,
  meetBot,
  pickChoice,
  sendChip,
  sendText,
  startOver,
} from './chatStore';
import type { ChatItem, ItemOf } from './types';
import { handBack, stopAgent, takeOver, undoMemory } from './workActions';
import { BOT_AGENTS } from '../kit/botAgents';
import { STORIES } from './stories';
import { BROWSE_CHIP } from './workFlows';

const FIX_CHIP = STORIES[0].ask;

beforeEach(() => {
  mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  startOver();
});

afterEach(() => {
  mock.timers.reset();
});

/** Lets the bot finish everything it has queued. */
function drain() {
  for (let step = 0; step < 400; step += 1) mock.timers.tick(100);
}

function latest<K extends ChatItem['kind']>(kind: K): ItemOf<K> {
  const item = botChatSnapshot().items.findLast((candidate) => candidate.kind === kind);
  assert.ok(item, `no ${kind} in the chat`);
  return item as ItemOf<K>;
}

const has = (kind: ChatItem['kind']) => botChatSnapshot().items.some((item) => item.kind === kind);

function meet() {
  const { name, look, delegation, home } = botChatSnapshot();
  meetBot({
    name,
    look,
    delegation: { ...delegation, workspaces: ['/code/notes'] },
    team: [...BOT_AGENTS],
    home,
  });
}

const openQuestions = () =>
  botChatSnapshot().items.filter((item) => item.kind === 'choice' && item.picked === null);

test('the bot texts first, asks one question at a time and keeps the answers', () => {
  meet();
  drain();
  assert.equal(latest('choice').asks, 'name');
  sendText('Call me Sam.');
  drain();
  assert.equal(openQuestions().length, 1);
  pickChoice(latest('choice').id, 'Something new');
  drain();
  assert.equal(openQuestions().length, 1);
  sendText('Only on Fridays');
  drain();
  const { memory, chips } = botChatSnapshot();
  assert.deepEqual(memory, [
    'You go by Sam.',
    'First in notes: something new',
    'How you like updates: Only on Fridays',
  ]);
  assert.deepEqual(
    chips,
    STORIES.map(({ ask }) => ask),
  );
  undoMemory(latest('memory'));
  assert.deepEqual(botChatSnapshot().memory, []);
});

test('texting a job cuts the introduction short, whether or not it is asking', () => {
  for (const wait of [1500, 20_000]) {
    startOver();
    meet();
    mock.timers.tick(wait);
    sendText(FIX_CHIP);
    drain();
    assert.ok(has('pull-request'));
    assert.equal(openQuestions().length, 0);
    assert.equal(botChatSnapshot().memory.length, 0);
  }
});

test('a suggestion sends once, however fast it is pressed', () => {
  loadSampleDay();
  sendText('hello');
  drain();
  const [chip] = botChatSnapshot().chips;
  sendChip(chip);
  sendChip(chip);
  drain();
  const sent = botChatSnapshot().items.filter(
    (item) => item.kind === 'text' && item.from === 'you' && item.text === chip,
  );
  assert.equal(sent.length, 1);
});

test('stopping every agent ends the work before a pull request appears', () => {
  meet();
  sendText(FIX_CHIP);
  while (!has('team')) mock.timers.tick(100);
  for (const { chat } of latest('team').agents) stopAgent(latest('team'), chat);
  drain();
  assert.ok(!has('pull-request'));
});

test('taking over holds the bot where it is, and handing back lets it finish', () => {
  meet();
  sendText(BROWSE_CHIP);
  for (let step = 0; step < 80; step += 1) mock.timers.tick(100);
  assert.notEqual(latest('browser').browser.mood, 'needs_you');
  takeOver(latest('browser'));
  drain();
  assert.notEqual(latest('browser').browser.mood, 'needs_you');
  handBack(latest('browser'));
  drain();
  assert.equal(latest('browser').browser.mood, 'needs_you');
  takeOver(latest('browser'));
  handBack(latest('browser'));
  drain();
  assert.equal(latest('browser').browser.mood, 'done');
  assert.ok(has('before-after'));
});
