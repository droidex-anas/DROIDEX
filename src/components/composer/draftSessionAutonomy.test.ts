import assert from 'node:assert/strict';
import test from 'node:test';

import { draftSessionAutonomy } from './draftSessionAutonomy';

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
