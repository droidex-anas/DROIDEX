import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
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
    const prompt = `Look\n\n@${file(name)}`;
    assert.deepEqual(claudeUserContent(prompt, dir).content, [
      { type: 'text', text: prompt },
      {
        type: 'image',
        source: { type: 'base64', media_type: 'image/png', data: PNG.toString('base64') },
      },
    ]);
  }
});
