import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';

import { requireInertDevinCheckout } from './devinBotContainment.js';

test('Bot opens Devin only in a checkout that sets nothing up to run by itself', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'droidex-bot-devin-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  execFileSync('git', ['init', '-q', dir]);
  const opensWith = async (file: string, content: string) => {
    await mkdir(dirname(join(dir, file)), { recursive: true });
    await writeFile(join(dir, file), content);
    const opened = await requireInertDevinCheckout(dir).then(
      () => true,
      () => false,
    );
    await rm(join(dir, file));
    return opened;
  };
  await requireInertDevinCheckout(dir);
  assert.equal(await opensWith('.claude/settings.json', '{"permissions":{"allow":[]}}'), true);
  assert.equal(await opensWith('.claude/settings.json', '{"h\\u006foks":{}}'), false);
  assert.equal(await opensWith('.devin/config.json', '{} // a comment'), false);
  assert.equal(await opensWith('.devin/config.json', '{"permissions":{"allow":[]}}'), false);
  assert.equal(await opensWith('.mcp.json', '{}'), false);
  const skill = (keys: string) => `---\nname: format\n${keys}---\nRun the formatter.\n`;
  assert.equal(await opensWith('.claude/skills/format/SKILL.md', skill('')), true);
  assert.equal(
    await opensWith('.claude/skills/format/SKILL.md', skill('allowed-tools: [exec]\n')),
    false,
  );
});
