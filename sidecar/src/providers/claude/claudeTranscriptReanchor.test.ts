import test from 'node:test';
import assert from 'node:assert/strict';
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  existsSync,
  readFileSync,
  readdirSync,
  rmSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sessionSummary } from '../../testing/sessionSummaryFixture.js';
import { ClaudeProvider } from './ClaudeProvider.js';
import { hasClaudeTranscript, relocateClaudeTranscripts } from './claudeTranscriptReanchor.js';

const checkout = '/repo/.worktrees/task-x/repo';

function fixture() {
  const config = mkdtempSync(join(tmpdir(), 'claude-reanchor-'));
  process.env.CLAUDE_CONFIG_DIR = config;
  const projects = join(config, 'projects');
  return {
    write(key: string, sessionId: string, content: string) {
      mkdirSync(join(projects, key), { recursive: true });
      writeFileSync(join(projects, key, `${sessionId}.jsonl`), content);
    },
    read(key: string, sessionId: string) {
      const file = join(projects, key, `${sessionId}.jsonl`);
      return existsSync(file) ? readFileSync(file, 'utf8') : undefined;
    },
    // A file where a project directory belongs makes copies into it fail.
    block(key: string) {
      writeFileSync(join(projects, key), '');
    },
    unblock(key: string) {
      rmSync(join(projects, key));
    },
    files(key: string) {
      return readdirSync(join(projects, key));
    },
    cleanup() {
      rmSync(config, { recursive: true, force: true });
      delete process.env.CLAUDE_CONFIG_DIR;
    },
  };
}

function chat(providerSessionId: string, cwd: string, provider: 'claude' | 'codex' = 'claude') {
  return sessionSummary({ appSessionId: providerSessionId, providerSessionId, provider, cwd });
}

test('reanchored Claude chats take their transcripts into the new project directory', () => {
  const f = fixture();
  try {
    f.write('-repo--worktrees-task-x-repo', 's1', 'root\n');
    f.write('-repo--worktrees-task-x-repo-packages-app', 's2', 'nested\n');
    f.write('-repo--worktrees-task-x-repo', 's3', 'codex\n');
    relocateClaudeTranscripts(
      [chat('s1', '/repo'), chat('s2', '/repo/packages/app'), chat('s3', '/repo', 'codex')],
      checkout,
      '/repo',
    );
    assert.equal(f.read('-repo', 's1'), 'root\n');
    assert.equal(f.read('-repo-packages-app', 's2'), 'nested\n');
    assert.deepEqual(f.files('-repo'), ['s1.jsonl'], 'no staged copy is left behind');
    assert.equal(f.read('-repo', 's3'), undefined, 'only Claude files transcripts by cwd');
  } finally {
    f.cleanup();
  }
});

test('relocation never overwrites and repeating it changes nothing', () => {
  const f = fixture();
  try {
    f.write('-repo--worktrees-task-x-repo', 's1', 'copy\n');
    f.write('-repo', 's1', 'original\n');
    relocateClaudeTranscripts([chat('s1', '/repo'), chat('s1', '/repo')], checkout, '/repo');
    assert.equal(f.read('-repo', 's1'), 'original\n');
    relocateClaudeTranscripts([chat('missing', '/repo')], checkout, '/repo');
    assert.equal(f.read('-repo', 'missing'), undefined);
  } finally {
    f.cleanup();
  }
});

test('a failed copy is reported so the removal can retry it', () => {
  const f = fixture();
  try {
    f.write('-repo--worktrees-task-x-repo', 's1', 'kept\n');
    f.block('-repo');
    assert.throws(() => relocateClaudeTranscripts([chat('s1', '/repo')], checkout, '/repo'));
    f.unblock('-repo');
    relocateClaudeTranscripts([chat('s1', '/repo')], checkout, '/repo');
    assert.equal(f.read('-repo', 's1'), 'kept\n');
  } finally {
    f.cleanup();
  }
});

test('long checkout paths use the truncated, hashed key Claude Code derives', () => {
  const f = fixture();
  try {
    const anchor = `/Users/dev/${'deeply-nested-folder/'.repeat(10)}`.slice(0, -1);
    const longCheckout = `${anchor}/.worktrees/a-very-long-temporary-name/repo`;
    // Both keys come from the Claude Agent SDK's own function for these paths:
    // they share the 200-character cut and differ only in the hash.
    const prefix = `-Users-dev-${'deeply-nested-folder-'.repeat(9)}`;
    f.write(`${prefix}-sqcbmz`, 's1', 'long\n');
    relocateClaudeTranscripts([chat('s1', anchor)], longCheckout, anchor);
    assert.equal(f.read(`${prefix}-bdxovz`, 's1'), 'long\n');
  } finally {
    f.cleanup();
  }
});

test('a saved chat is found by its file, whatever is in it and wherever it ran', () => {
  const f = fixture();
  try {
    f.write('-elsewhere', 'saved', '{"type":"queue-operation"}\n');
    assert.equal(hasClaudeTranscript('saved'), true);
    assert.equal(hasClaudeTranscript('never-saved'), false);
  } finally {
    f.cleanup();
  }
});

test('a chat with no folder on record forks beside its transcript, where the copy resumes', async () => {
  const f = fixture();
  try {
    const sessionId = '6f2b1c1e-6d0f-4b7e-9a53-0d6f3f1f7a10';
    const [firstPrompt, firstAnswer, secondPrompt, secondAnswer] = [1, 2, 3, 4].map(
      (index) => `00000000-0000-4000-8000-00000000000${index}`,
    );
    const line = (type: string, uuid: string, parentUuid: string | null, content: string) =>
      JSON.stringify({ type, uuid, parentUuid, sessionId, message: { role: type, content } });
    f.write(
      '-app-chats',
      sessionId,
      [
        line('user', firstPrompt, null, 'one'),
        line('assistant', firstAnswer, firstPrompt, 'first'),
        line('user', secondPrompt, firstAnswer, 'two'),
        line('assistant', secondAnswer, secondPrompt, 'second'),
      ].join('\n') + '\n',
    );
    const provider = new ClaudeProvider();
    const source = { providerSessionId: sessionId, title: 'Copy' };

    const whole = await provider.fork(source);
    assert.match(f.read('-app-chats', whole.providerSessionId) ?? '', /"second"/);
    assert.deepEqual([...(whole.forkPointRenames?.keys() ?? [])], [firstPrompt, secondPrompt]);

    const cut = await provider.fork({ ...source, forkPointId: firstPrompt });
    const cutTranscript = f.read('-app-chats', cut.providerSessionId) ?? '';
    assert.match(cutTranscript, /"first"/);
    assert.doesNotMatch(cutTranscript, /"two"/);
  } finally {
    f.cleanup();
  }
});
