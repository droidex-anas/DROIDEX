import test from 'node:test';
import assert from 'node:assert/strict';
import { rememberSeen, wasSeen } from './seenAnnouncements';
import { withFailingLocalStorage, withLocalStorageMap } from '../../test/localStorage';

test('an announcement is remembered as seen on its own, cards closed in the old sidebar included', () => {
  withLocalStorageMap({ 'droid-sidebar-card-seen:remote-launch': '1' }, () => {
    assert.equal(wasSeen('remote-launch'), true);
    assert.equal(wasSeen('suggestions'), false);
    rememberSeen('suggestions');
    assert.equal(wasSeen('suggestions'), true);
  });
});

test('without storage nothing is announced', () => {
  withFailingLocalStorage(() => {
    assert.equal(wasSeen('suggestions'), true);
    rememberSeen('suggestions');
  });
});
