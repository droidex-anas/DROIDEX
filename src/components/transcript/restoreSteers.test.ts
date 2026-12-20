import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Action } from '../../hooks/useStore';
import { addLocalSteer } from '../../lib/localSteers';
import { returnSteersOnStop } from './restoreSteers';

test('Stop gives the steers typed here back to the composer, never a lead message', () => {
  const typed = { id: 'typed', text: 'also check the tests', skills: [], files: [] };
  addLocalSteer('chat', { id: typed.id, text: typed.text, sentAt: 1 }, typed);
  const seeded: Action[] = [];
  returnSteersOnStop((action) => seeded.push(action), 'chat', [
    { id: 'typed', text: typed.text, canWithdraw: true },
    { id: 'lead', text: 'From the lead:\n\nRebase first.', canWithdraw: true },
  ]);
  assert.deepEqual(seeded, [
    { type: 'SEED_COMPOSER', text: typed.text, appSessionId: 'chat', focus: true, prompt: typed },
  ]);
});
