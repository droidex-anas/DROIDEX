import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { claudeUserContent, unquoteFileMentions } from './claudeFileMentions.js';

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

test('attached files reach Claude Code whatever their path holds, and its copy reads back as sent', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'droidex mentions '));
  t.after(() => {
    rmSync(dir, { recursive: true, force: true });
  });
  const file = (name: string) => {
    writeFileSync(join(dir, name), PNG);
    return join(dir, name);
  };
  const [plain, second] = [file('a.png'), file('b.csv')];
  const sent = `Look\n\n@${plain} @${second} @src/app.ts\n\n@anas please review`;
  const { content } = claudeUserContent(sent, dir);
  assert.equal(content, `Look\n\n@"${plain}" @"${second}" @src/app.ts\n\n@anas please review`);
  assert.equal(unquoteFileMentions(content as string), sent);

  for (const name of ['my "odd" pic.png', 'shot #1.png']) {
    const odd = file(name);
    const text = `Look\n\n@"${second}" @${odd}`;
    const prompt = `Look\n\n@${second} @${odd}`;
    assert.equal(unquoteFileMentions(text), prompt);
    assert.deepEqual(claudeUserContent(prompt, dir).content, [
      { type: 'text', text },
      {
        type: 'image',
        source: { type: 'base64', media_type: 'image/png', data: PNG.toString('base64') },
      },
    ]);
  }
});

test('one message reports each attached file that could not be sent, and only those', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'droidex mentions '));
  t.after(() => {
    rmSync(dir, { recursive: true, force: true });
  });
  const file = (name: string) => {
    writeFileSync(join(dir, name), PNG);
    return join(dir, name);
  };
  const [sent, locked, large] = [file('a.png'), file('locked.csv'), file('large #1.png')];
  chmodSync(locked, 0o000);
  truncateSync(large, 10 * 1024 * 1024 + 1);
  const deleted = join(dir, 'gone', 'deleted.png');
  for (const folder of ['src', 'types']) mkdirSync(join(dir, folder));

  const { content, notices } = claudeUserContent(
    `Look\n\n@${sent} @${deleted} @${locked} @${large} @src/gone.ts`,
    dir,
  );
  assert.equal(content, `Look\n\n@"${sent}" @${deleted} @${locked} @${large} @src/gone.ts`);
  assert.deepEqual(
    notices.map((notice) => /"([^"]+)"/.exec(notice)?.[1]),
    // Root reads a file whatever its mode.
    ['deleted.png', ...(process.getuid?.() === 0 ? [] : ['locked.csv']), 'large #1.png', 'gone.ts'],
  );

  const prose = [
    '@anas please fix app.ts',
    '@anas please review src/app.ts',
    '@john.smith',
    '@types/node',
    '@/no-such-alias/utils.ts has a bug',
    '@/components is broken',
    `@${sent}#L10`,
  ];
  assert.deepEqual(claudeUserContent(prose.join('\n\n'), dir).notices, []);
});
