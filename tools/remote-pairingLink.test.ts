import assert from 'node:assert/strict';
import test from 'node:test';

import { pairingLink, pastedPairingPath } from '../remote-web/src/pairingLink';

const PIN = 'a'.repeat(21) + '-' + 'B'.repeat(20) + '_';

test('a pasted pairing link from any Remote origin opens on this origin with its key', () => {
  const link = pairingLink('https://droidex.vercel.app', 'ada', PIN);
  assert.equal(pastedPairingPath(link), `/ada#key=${PIN}`);
  assert.equal(pastedPairingPath(`  https://remote.example/ada#key=${PIN}\n`), `/ada#key=${PIN}`);
});

test('a bare username opens the laptop this browser already paired', () => {
  assert.equal(pastedPairingPath('ada'), '/ada');
  assert.equal(pastedPairingPath('@ada'), '/ada');
});

test('links without a valid username or laptop key are refused', () => {
  for (const input of [
    '',
    'Ada',
    'api',
    'https://droidex.vercel.app/ada',
    'https://droidex.vercel.app/ada#key=short',
    `https://droidex.vercel.app/public/ada#key=${PIN}`,
    `https://droidex.vercel.app/api#key=${PIN}`,
    `javascript:/ada#key=${PIN}`,
  ])
    assert.equal(pastedPairingPath(input), null, input);
});
