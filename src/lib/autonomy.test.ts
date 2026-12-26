import test from 'node:test';
import { loadDefaultPermissionMode } from './permissionSemantics';
import assert from 'node:assert/strict';

import {
  autonomyConsequence,
  AUTONOMY_LEVELS,
  FIRST_RUN_DEFAULT_AUTONOMY,
  loadDefaultAutonomy,
  missionStartAllowed,
  normalizeAutonomy,
  saveDefaultAutonomy,
} from './autonomy';
import { withLocalStorageMap } from '../test/localStorage';

test('normalizeAutonomy accepts only the five canonical levels', () => {
  assert.deepEqual(AUTONOMY_LEVELS, ['off', 'low', 'medium', 'high', 'bypass']);
  for (const level of AUTONOMY_LEVELS) assert.equal(normalizeAutonomy(level), level);
  assert.equal(normalizeAutonomy('MAX'), undefined);
  assert.equal(normalizeAutonomy(''), undefined);
  assert.equal(normalizeAutonomy(undefined), undefined);
  assert.equal(normalizeAutonomy(42), undefined);
});

test('first run defaults to medium and persisted values round-trip', () => {
  withLocalStorageMap({}, () => {
    assert.equal(loadDefaultAutonomy(), FIRST_RUN_DEFAULT_AUTONOMY);
    assert.equal(FIRST_RUN_DEFAULT_AUTONOMY, 'medium');
    saveDefaultAutonomy('low');
    assert.equal(loadDefaultAutonomy(), 'low');
  });
});

test('a corrupt persisted value falls back to the first-run default', () => {
  withLocalStorageMap({ 'droid-default-autonomy': 'yolo' }, () => {
    assert.equal(loadDefaultAutonomy(), FIRST_RUN_DEFAULT_AUTONOMY);
  });
});

test('only high and bypass autonomy allow a mission to start', () => {
  assert.equal(missionStartAllowed('bypass'), true);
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

test('a mode names its consequence only where the harness qualifies it', () => {
  for (const level of AUTONOMY_LEVELS) assert.ok(autonomyConsequence('codex', level));
  // Claude only qualifies Auto, and Droid qualifies Full access and Bypass permissions.
  assert.deepEqual(
    AUTONOMY_LEVELS.filter((level) => autonomyConsequence('claude', level)),
    ['medium'],
  );
  assert.deepEqual(
    AUTONOMY_LEVELS.filter((level) => autonomyConsequence('droid', level)),
    ['high', 'bypass'],
  );
  for (const level of ['off', 'low'] as const)
    assert.match(autonomyConsequence('devin', level) ?? '', /no mode that asks before edits/);
  assert.deepEqual(
    AUTONOMY_LEVELS.filter((level) => autonomyConsequence('opencode', level)),
    AUTONOMY_LEVELS,
  );
  assert.match(autonomyConsequence('opencode', 'off') ?? '', /asks before file edits and commands/);
  assert.match(
    autonomyConsequence('opencode', 'low') ?? '',
    /commands and other actions still ask/,
  );
  assert.match(autonomyConsequence('opencode', 'high') ?? '', /mode switches still ask/);
  assert.match(autonomyConsequence('opencode', 'bypass') ?? '', /other tool calls/);
});
