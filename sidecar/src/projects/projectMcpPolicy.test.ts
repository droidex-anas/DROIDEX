import assert from 'node:assert/strict';
import test from 'node:test';
import { PROJECT_TOOL_SETS } from '@droidex/protocol';

import { projectToolRole } from './projectSessionTools.js';

test('new chats use current Project tools while persisted versions retain their role', () => {
  for (const projectTools of PROJECT_TOOL_SETS)
    assert.equal(projectToolRole({ projectTools }), projectTools.split('-')[0]);
  assert.equal(projectToolRole({}), undefined);
});
