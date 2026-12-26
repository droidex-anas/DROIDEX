import test from 'node:test';
import { loadDefaultPermissionMode } from './permissionSemantics';
import assert from 'node:assert/strict';

import { missionStartAllowed, saveDefaultAutonomy } from './autonomy';
import { withLocalStorageMap } from '../test/localStorage';

test('only high autonomy allows a mission to start', () => {
  assert.equal(missionStartAllowed('high'), true);
  assert.equal(missionStartAllowed('medium'), false);
  assert.equal(missionStartAllowed('low'), false);
  assert.equal(missionStartAllowed('off'), false);
});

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
