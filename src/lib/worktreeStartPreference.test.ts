import assert from 'node:assert/strict';
import test from 'node:test';
import { withFailingLocalStorage, withLocalStorageMap } from '../test/localStorage';
import {
  defaultChatExecutionMode,
  defaultExecutionModeForCwd,
  setDefaultChatExecutionMode,
} from './worktreeStartPreference';

test('defaultChatExecutionMode defaults to local and persists valid selections', () => {
  const map = new Map<string, string>();
  withLocalStorageMap(map, () => {
    assert.equal(defaultChatExecutionMode(), 'local');
    assert.equal(defaultExecutionModeForCwd('/repo'), 'local');
    assert.equal(defaultExecutionModeForCwd(''), 'local');

    assert.equal(setDefaultChatExecutionMode('worktree'), true);
    assert.equal(defaultChatExecutionMode(), 'worktree');
    assert.equal(defaultExecutionModeForCwd('/repo'), 'worktree');
    assert.equal(defaultExecutionModeForCwd(''), 'local');

    assert.equal(setDefaultChatExecutionMode('persistent-worktree'), true);
    assert.equal(defaultChatExecutionMode(), 'persistent-worktree');
    assert.equal(defaultExecutionModeForCwd('/repo'), 'persistent-worktree');
    assert.equal(defaultExecutionModeForCwd(''), 'local');

    map.set('droid-default-worktree-mode-v1', 'invalid');
    assert.equal(defaultChatExecutionMode(), 'local');
  });

  withFailingLocalStorage(() => {
    assert.equal(defaultChatExecutionMode(), 'local');
    assert.equal(setDefaultChatExecutionMode('worktree'), false);
  });
});
