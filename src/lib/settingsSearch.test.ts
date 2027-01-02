import test from 'node:test';
import assert from 'node:assert/strict';
import { searchSettings, splitMatches, type SettingsTab } from './settingsSearch';

const bestTabForQuery = (query: string, hidden?: ReadonlySet<SettingsTab>) =>
  searchSettings(query, hidden)[0]?.tab ?? null;

test('settings search ranks controls under their shipped tabs and jumps to the right screen', () => {
  assert.deepEqual(searchSettings('play sound')[0]?.best, {
    tab: 'Notifications',
    label: 'Play notification sound',
  });
  assert.deepEqual(searchSettings('mcp')[0]?.best, { tab: 'MCP servers' });
  assert.equal(searchSettings('translucent')[0]?.tab, 'Appearance');
  assert.equal(searchSettings('image paste')[0]?.tab, 'General');
  assert.equal(searchSettings('cli status')[0]?.tab, 'Setup & updates');
  assert.equal(searchSettings('default autonomy')[0]?.tab, 'Configuration');
  assert.equal(searchSettings('crash reports')[0]?.tab, 'Privacy & diagnostics');
  assert.equal(searchSettings('remove worktree')[0]?.tab, 'Worktrees');
  assert.deepEqual(searchSettings('default worktree')[0]?.best, {
    tab: 'Worktrees',
    label: 'Default for new chats',
  });
  assert.deepEqual(searchSettings('work locally')[0]?.best, {
    tab: 'Worktrees',
    label: 'Default for new chats',
  });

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
  assert.equal(bestTabForQuery('general'), 'General');
  assert.equal(bestTabForQuery('banner'), 'Notifications');
  assert.equal(bestTabForQuery('git worktree'), 'Worktrees');
  assert.equal(bestTabForQuery('zzzz-no-match'), null);
  assert.equal(bestTabForQuery(''), null);
});

// A Remote browser hides laptop-only tabs; ranking them anyway made search
// auto-open the hidden Passwords & keys tab instead of the visible match.
test('settings search ranks only the tabs that are shown', () => {
  const remoteHidden = new Set<SettingsTab>(['Passwords & keys']);

  assert.equal(bestTabForQuery('tokens'), 'Passwords & keys');
  assert.deepEqual(
    searchSettings('tokens', remoteHidden).map(({ tab }) => tab),
    ['General'],
  );
  assert.equal(bestTabForQuery('tokens', remoteHidden), 'General');

  assert.equal(bestTabForQuery('keychain'), 'Passwords & keys');
  assert.deepEqual(searchSettings('keychain', remoteHidden), []);
  assert.equal(bestTabForQuery('keychain', remoteHidden), null);
});

test('a result says which word was found when its name does not have it', () => {
  assert.deepEqual(searchSettings('notion')[0], {
    tab: 'MCP servers',
    settings: [{ label: 'Connectors', via: 'notion' }],
    best: { tab: 'MCP servers', label: 'Connectors' },
  });
  assert.deepEqual(splitMatches('Passwords & keys', 'key'), [
    { text: 'Passwords & ', isMatch: false },
    { text: 'key', isMatch: true },
    { text: 's', isMatch: false },
  ]);
});
