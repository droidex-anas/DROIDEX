import assert from 'node:assert/strict';
import { afterEach, beforeEach, mock, test } from 'node:test';
import {
  botChatSnapshot,
  loadSampleDay,
  meetBot,
  sendChip,
  sendText,
  startOver,
} from './chatStore';
import type { ChatItem, ItemOf } from './types';
import { handBack, saveMemory, startPlan, stopAgent, takeOver, undoMemory } from './workActions';
import { BROWSE_CHIP, FIX_CHIP } from './workFlows';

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
  const { name, look, areas, connected, checkIn, startPolicy, instructions } = botChatSnapshot();
  meetBot({ name, look, areas, connected, checkIn, startPolicy, instructions });
  drain();
}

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
  drain();
  startPlan(latest('plan'));
  mock.timers.tick(1000);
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

test('undoing a saved memory leaves the instructions as they were', () => {
  meet();
  const before = botChatSnapshot().instructions;
  sendText(FIX_CHIP);
  drain();
  const plan = latest('plan');
  // Any item can carry the test's memory; the store only needs its id.
  saveMemory(plan.id, 'Squash small fixes');
  assert.equal(botChatSnapshot().instructions, `${before}\nSquash small fixes`);
  undoMemory({ ...plan, kind: 'memory', text: 'Squash small fixes', saved: true });
  assert.equal(botChatSnapshot().instructions, before);
});
