import assert from 'node:assert/strict';
import test from 'node:test';
import {
  makeActivityRow,
  makeDecision,
  makeSnapshot,
} from '../../features/bot/client.test-fixtures';
import { GLAD_MS, moodOf } from './botView';

const met = { profile: { appearance: '{}', revision: 1 } };

test('its face shows what it is at, even while a question of its waits for you', () => {
  const snapshot = makeSnapshot({ ...met, decisions: [makeDecision()] });
  assert.equal(moodOf(snapshot, 'searching'), 'scouting');
  assert.equal(moodOf(snapshot, 'working'), 'working');
  assert.equal(moodOf(snapshot, null), 'needs_you');
});

test('a finished job keeps it smiling for a moment', () => {
  const activity = [makeActivityRow({ status: 'verified', changedAt: 1000 })];
  const snapshot = makeSnapshot({ ...met, decisions: [], activity });
  assert.equal(moodOf(snapshot, null, 1000 + GLAD_MS - 1), 'done');
  assert.equal(moodOf(snapshot, null, 1000 + GLAD_MS), 'idle');
});
