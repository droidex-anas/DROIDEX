import assert from 'node:assert/strict';
import test from 'node:test';

import { secretScrubber } from './scrub.js';

const value = 'ghp_a/b+c=d"e\\f?é';

test('every common spelling of a secret is replaced by its name', () => {
  const bytes = Buffer.from(value);
  const spellings = [
    value,
    bytes.toString('base64'),
    bytes.toString('base64').replace(/=+$/, ''),
    bytes.toString('base64url'),
    bytes.toString('hex'),
    bytes.toString('hex').toUpperCase(),
    encodeURIComponent(value),
    JSON.stringify(value).slice(1, -1),
  ];
  const { scrub } = secretScrubber({ GH_TOKEN: value });
  for (const spelling of spellings) {
    assert.equal(scrub(`before ${spelling} after`), 'before [secret GH_TOKEN] after', spelling);
  }
});

test('a secret cut off by truncation does not leave its start behind', () => {
  const scrubber = secretScrubber({ GH_TOKEN: 'ghp_0123456789abcdef' });
  assert.equal(scrubber.trimPartialTail('done\nghp_0123'), 'done\n');
});
