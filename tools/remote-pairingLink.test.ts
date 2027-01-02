import assert from 'node:assert/strict';
import test from 'node:test';

import { pairingLink, readPairingLink } from '../packages/remote/src/pairingLink';

const PIN = 'a'.repeat(21) + '-' + 'B'.repeat(20) + '_';
const INVITE = 'C'.repeat(43);

test('a pasted or scanned pairing link gives its key, and its invite if it has one', () => {
  const link = pairingLink('https://droidex.vercel.app', 'ada', PIN);
  assert.deepEqual(readPairingLink(link), { handle: 'ada', pin: PIN });
  const invited = pairingLink('https://remote.example', 'ada', PIN, INVITE);
  assert.deepEqual(readPairingLink(`  ${invited}\n`), { handle: 'ada', pin: PIN, invite: INVITE });
});

test('a bare username opens the laptop this browser already paired', () => {
  assert.deepEqual(readPairingLink('ada'), { handle: 'ada' });
  assert.deepEqual(readPairingLink('@ada'), { handle: 'ada' });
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
    assert.equal(readPairingLink(input), null, input);
});
