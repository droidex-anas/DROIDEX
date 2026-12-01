import assert from 'node:assert/strict';
import test from 'node:test';

import { draftSessionAutonomy } from './draftSessionAutonomy';

test('design and project drafts start at full autonomy by default', () => {
  for (const surface of [
    { design: true, project: false },
    { design: false, project: true },
  ]) {
    assert.equal(
      draftSessionAutonomy({ ...surface, override: null, appDefault: 'medium' }),
      'high',
    );
  }
});

test('an explicit project level wins while an ordinary draft follows the app default', () => {
  assert.equal(
    draftSessionAutonomy({ design: false, project: true, override: 'low', appDefault: 'medium' }),
    'low',
  );
  assert.equal(
    draftSessionAutonomy({ design: false, project: false, override: null, appDefault: 'medium' }),
    'medium',
  );
  assert.equal(
    draftSessionAutonomy({ design: true, project: false, override: 'low', appDefault: 'medium' }),
    'high',
  );
});
