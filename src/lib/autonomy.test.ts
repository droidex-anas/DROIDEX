import test from 'node:test';
import { loadDefaultPermissionMode } from './permissionSemantics';
import assert from 'node:assert/strict';

import { saveDefaultAutonomy } from './autonomy';
import { withLocalStorageMap } from '../test/localStorage';

test('permission semantics reset the saved default once and new installs start supervised', () => {
  withLocalStorageMap({ 'droid-default-autonomy': 'high' }, () => {
    assert.equal(loadDefaultPermissionMode(), 'off');
    saveDefaultAutonomy('low');
    assert.equal(loadDefaultPermissionMode(), 'low');
  });
  withLocalStorageMap({}, () => assert.equal(loadDefaultPermissionMode(), 'off'));
  withLocalStorageMap({ 'droid-permission-semantics-revision': '1' }, () =>
    assert.equal(loadDefaultPermissionMode(), 'off'),
  );
});
