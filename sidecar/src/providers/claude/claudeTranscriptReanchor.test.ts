import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { originalCwdBeforeReanchor, reanchorClaudeTranscript } from './claudeTranscriptReanchor.js';

const key = (cwd: string) => cwd.replace(/[^a-zA-Z0-9]/g, '-');

function fixture() {
  const config = mkdtempSync(join(tmpdir(), 'claude-reanchor-'));
  process.env.CLAUDE_CONFIG_DIR = config;
  return {
    projects: join(config, 'projects'),
    cleanup() {
      rmSync(config, { recursive: true, force: true });
      delete process.env.CLAUDE_CONFIG_DIR;
    },
  };
}

test('reanchoring copies the transcript into the new project directory', () => {
  const f = fixture();
  try {
    const from = '/repo/.worktrees/task-x/repo';
    const to = '/repo';
    mkdirSync(join(f.projects, key(from)), { recursive: true });
    writeFileSync(join(f.projects, key(from), 's1.jsonl'), '{"a":1}\n');
    reanchorClaudeTranscript('s1', from, to);
    assert.equal(readFileSync(join(f.projects, key(to), 's1.jsonl'), 'utf8'), '{"a":1}\n');
  } finally {
    f.cleanup();
  }
});

test('an existing target transcript is never overwritten', () => {
  const f = fixture();
  try {
    const from = '/repo/.worktrees/task-x/repo';
    const to = '/repo';
    mkdirSync(join(f.projects, key(from)), { recursive: true });
    mkdirSync(join(f.projects, key(to)), { recursive: true });
    writeFileSync(join(f.projects, key(from), 's2.jsonl'), 'copy\n');
    writeFileSync(join(f.projects, key(to), 's2.jsonl'), 'original\n');
    reanchorClaudeTranscript('s2', from, to);
    assert.equal(readFileSync(join(f.projects, key(to), 's2.jsonl'), 'utf8'), 'original\n');
  } finally {
    f.cleanup();
  }
});

test('a missing source is a no-op and the reverse rebase recovers the original cwd', () => {
  const f = fixture();
  try {
    reanchorClaudeTranscript('missing', '/repo/.worktrees/t/repo', '/repo');
    assert.equal(existsSync(join(f.projects, key('/repo'), 'missing.jsonl')), false);
    assert.equal(
      originalCwdBeforeReanchor('/repo/sub', '/repo/.worktrees/t/repo', '/repo'),
      '/repo/.worktrees/t/repo/sub',
    );
  } finally {
    f.cleanup();
  }
});
