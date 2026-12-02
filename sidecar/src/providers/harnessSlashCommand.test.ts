import assert from 'node:assert/strict';
import test from 'node:test';

import { harnessSlashCommand } from './harnessSlashCommand.js';

test('codex harness operations are slash commands but other slashes are ordinary input', () => {
  assert.equal(harnessSlashCommand('codex', '/compact'), true);
  assert.equal(harnessSlashCommand('codex', '/review'), true);
  assert.equal(harnessSlashCommand('codex', '/review the last commit'), true);
  assert.equal(harnessSlashCommand('codex', '/status'), false);
  assert.equal(harnessSlashCommand('codex', '/compactly written'), false);
});

test('droid, claude, devin, and opencode dispatch any leading slash in the harness', () => {
  for (const kind of ['droid', 'claude', 'devin', 'opencode'] as const) {
    assert.equal(harnessSlashCommand(kind, '/compact'), true, kind);
    assert.equal(harnessSlashCommand(kind, '/fast'), true, kind);
  }
});

test('/visualize is DROIDEX-owned and keeps its guidance wrapping for every provider', () => {
  for (const kind of ['droid', 'claude', 'codex', 'devin', 'opencode'] as const) {
    assert.equal(harnessSlashCommand(kind, '/visualize compare timings'), false, kind);
    assert.equal(harnessSlashCommand(kind, '/visualize'), false, kind);
  }
});

test('path-like prompts keep their guidance on every provider', () => {
  for (const kind of ['droid', 'claude', 'codex', 'devin', 'opencode'] as const) {
    assert.equal(harnessSlashCommand(kind, '/tmp/notes.md summarise this'), false, kind);
    assert.equal(harnessSlashCommand(kind, '/Users/ana/src check this'), false, kind);
    assert.equal(harnessSlashCommand(kind, '/etc/host.conf'), false, kind);
    assert.equal(harnessSlashCommand(kind, '//double-slash'), false, kind);
    assert.equal(harnessSlashCommand(kind, '/'), false, kind);
  }
});

test('ordinary prompts are never slash commands for any provider', () => {
  for (const kind of ['droid', 'claude', 'codex', 'devin', 'opencode'] as const) {
    assert.equal(harnessSlashCommand(kind, 'reshape the chart'), false, kind);
    assert.equal(harnessSlashCommand(kind, 'use /compact for this'), false, kind);
    assert.equal(harnessSlashCommand(kind, ''), false, kind);
  }
});
