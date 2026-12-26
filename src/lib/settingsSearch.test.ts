import test from 'node:test';
import assert from 'node:assert/strict';
import {
  bestTabForQuery,
  searchSettings,
  tabMatchesQuery,
  type SettingsTab,
} from './settingsSearch';

test('tabMatchesQuery keeps tabs whose content keywords match', () => {
  assert.equal(tabMatchesQuery('Notifications', ''), true);
  assert.equal(tabMatchesQuery('Notifications', 'play sound'), true);
  assert.equal(tabMatchesQuery('Notifications', 'banner'), true);
  assert.equal(tabMatchesQuery('Appearance', 'play sound'), false);
  assert.equal(tabMatchesQuery('Appearance', 'theme'), true);
  assert.equal(tabMatchesQuery('General', 'general'), true);
  assert.equal(tabMatchesQuery('General', 'compaction'), true);
  assert.equal(tabMatchesQuery('Setup & updates', 'onboarding'), true);
  assert.equal(tabMatchesQuery('Configuration', 'autonomy'), true);
  assert.equal(tabMatchesQuery('Worktrees', 'git worktree'), true);
  assert.equal(tabMatchesQuery('Privacy & diagnostics', 'sentry'), true);
  assert.equal(tabMatchesQuery('Keyboard shortcuts', 'hotkeys'), true);
  assert.equal(tabMatchesQuery('MCP servers', 'mcp'), true);
});

test('settings search ranks controls under their shipped tabs and jumps to the right screen', () => {
  const hits = searchSettings('play sound');
  assert.ok(hits.length > 0);
  assert.equal(hits[0].tab, 'Notifications');
  assert.match(hits[0].label.toLowerCase(), /sound/);
  assert.equal(searchSettings('translucent')[0]?.tab, 'Appearance');
  assert.equal(searchSettings('image paste')[0]?.tab, 'General');
  assert.equal(searchSettings('cli status')[0]?.tab, 'Setup & updates');
  assert.equal(searchSettings('default autonomy')[0]?.tab, 'Configuration');
  assert.equal(searchSettings('crash reports')[0]?.tab, 'Privacy & diagnostics');
  assert.equal(searchSettings('remove worktree')[0]?.tab, 'Worktrees');

  assert.equal(bestTabForQuery('play sound'), 'Notifications');
  assert.equal(bestTabForQuery('translucent'), 'Appearance');
  assert.equal(bestTabForQuery('autonomy'), 'Configuration');
  assert.equal(bestTabForQuery('onboarding'), 'Setup & updates');
  assert.equal(bestTabForQuery('compaction'), 'General');
  assert.equal(bestTabForQuery('sentry'), 'Privacy & diagnostics');
  assert.equal(bestTabForQuery('hotkeys'), 'Keyboard shortcuts');
  assert.equal(bestTabForQuery('mcp'), 'MCP servers');
  assert.equal(bestTabForQuery('connect devin'), 'Setup & updates');
  assert.equal(bestTabForQuery('connect opencode'), 'Setup & updates');
  assert.equal(bestTabForQuery('zzzz-no-match'), null);
  assert.equal(bestTabForQuery(''), null);
});

// A Remote browser hides laptop-only tabs; ranking them anyway made search
// auto-open the hidden Profile tab instead of the visible match.
test('settings search ranks only the tabs that are shown', () => {
  const remoteHidden = new Set<SettingsTab>(['Profile']);

  assert.ok(searchSettings('tokens').some((hit) => hit.tab === 'Profile'));
  assert.deepEqual(
    searchSettings('tokens', remoteHidden).map((hit) => hit.tab),
    ['Passwords & keys', 'General'],
  );
  assert.equal(bestTabForQuery('tokens', remoteHidden), 'Passwords & keys');

  assert.equal(bestTabForQuery('username'), 'Profile');
  assert.deepEqual(searchSettings('username', remoteHidden), []);
  assert.equal(bestTabForQuery('username', remoteHidden), null);
});
