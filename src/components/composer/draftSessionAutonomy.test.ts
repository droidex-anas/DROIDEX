import assert from 'node:assert/strict';
import test from 'node:test';

import { draftSessionAutonomy } from './draftSessionAutonomy';

test('design drafts start at full autonomy by default and preserve bypass', () => {
  assert.equal(
    draftSessionAutonomy({ design: true, override: null, appDefault: 'medium' }),
    'high',
  );
  assert.equal(
    draftSessionAutonomy({ design: true, override: null, appDefault: 'bypass' }),
    'bypass',
  );
});

test('an ordinary draft follows the app default', () => {
  assert.equal(
    draftSessionAutonomy({ design: false, override: null, appDefault: 'medium' }),
    'medium',
  );
  assert.equal(
    draftSessionAutonomy({ design: true, override: 'low', appDefault: 'medium' }),
    'high',
  );
});
