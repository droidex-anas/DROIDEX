import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import type { PermissionOutcome } from '@droidex/protocol';
import type { ProviderInteractions } from '../providers/interactions.js';
import { AppLevels } from './appLevels.js';
import { ComputerUse } from './ComputerUse.js';

const CHAT = 'chat-1';
const APPS = [
  { name: 'Notes', pid: 11, bundle_id: 'com.apple.Notes', presentation: 'foreground' },
  { name: 'Safari', pid: 12, bundle_id: 'com.apple.Safari', presentation: 'foreground' },
  { name: 'DROIDEX', pid: 13, bundle_id: 'app.droidex', presentation: 'foreground' },
  // The window of a development run, whose main process started this one.
  { name: 'Electron', pid: process.ppid, bundle_id: 'com.github.Electron', presentation: null },
];

// Stands in for agent-desktop: it logs its arguments and answers as it would.
function setup(t: TestContext, answer: PermissionOutcome = 'refuse') {
  const folder = mkdtempSync(join(tmpdir(), 'droidex-computer-use-'));
  const log = join(folder, 'calls');
  const binary = join(folder, 'agent-desktop');
  writeFileSync(
    binary,
    `#!${process.execPath}
const args = process.argv.slice(2);
require('node:fs').appendFileSync(${JSON.stringify(log)}, args.join(' ') + '\\n');
const app = args[args.indexOf('--app') + 1];
const window = args[args.indexOf('--window-id') + 1];
const answers = {
  'list-apps': { apps: ${JSON.stringify(APPS)} },
  session: { session_id: 'run-1' },
  'list-windows': [{ id: app }, { id: app + '-2', title: 'Second' }],
  snapshot: {
    snapshot_id: window,
    window: { id: window },
    tree: { role: 'window', children: [{ role: 'button', name: 'Send', ref_id: '@' + window + ':e1' }] },
  },
};
console.log(JSON.stringify({ ok: true, data: answers[args[0]] ?? {} }));
`,
  );
  chmodSync(binary, 0o755);
  const cards: string[] = [];
  const interactions: Pick<ProviderInteractions, 'requestApproval'> = {
    requestApproval: ({ request }) => {
      cards.push(request.detail);
      return Promise.resolve(answer);
    },
  };
  const computerUse = new ComputerUse(
    binary,
    {
      interactionsFor: () => interactions as ProviderInteractions,
      agentName: () => 'Claude Code',
      changed: () => undefined,
    },
    new AppLevels(join(folder, 'levels.json')),
    join(folder, 'state'),
  );
  t.after(async () => {
    await computerUse.close();
    rmSync(folder, { recursive: true, force: true });
  });
  const acted = () =>
    existsSync(log)
      ? readFileSync(log, 'utf8')
          .split('\n')
          .filter((line) => line && !/^(list-|session|cursor-overlay)/.test(line))
      : [];
  return { computerUse, cards, acted };
}

test('a browser can be read without asking, and clicking in it needs the user', async (t) => {
  const { computerUse, cards, acted } = setup(t);
  await computerUse.run(CHAT, { action: 'read', app: 'Safari' });
  assert.deepEqual(cards, []);
  const refused = await computerUse.run(CHAT, { action: 'click', app: 'Safari', ref: 'e1' });
  assert.match(String(refused), /did not allow/);
  assert.deepEqual(cards, ['Click "Send" in Safari']);
  assert.equal(acted().length, 1);
});

test('Allow once covers one call; Always allow is kept up to that level', async (t) => {
  const once = setup(t, 'proceed_once');
  await once.computerUse.run(CHAT, { action: 'read', app: 'Notes' });
  await once.computerUse.run(CHAT, { action: 'read', app: 'Notes' });
  assert.equal(once.cards.length, 2);

  const always = setup(t, 'proceed_always');
  await always.computerUse.run(CHAT, { action: 'read', app: 'Notes' });
  await always.computerUse.run('chat-2', { action: 'read', app: 'Notes' });
  assert.equal(always.cards.length, 1);
  await always.computerUse.run(CHAT, { action: 'click', app: 'Notes', ref: 'e1' });
  assert.equal(always.cards.length, 2);
});

test('DROIDEX itself is refused without a card, by name or bundle ID', async (t) => {
  const { computerUse, cards, acted } = setup(t, 'proceed_always');
  for (const app of ['DROIDEX', 'app.droidex', 'APP.DROIDEX', 'Electron'])
    await assert.rejects(computerUse.run(CHAT, { action: 'read', app }), /never use/);
  const droidex = { bundleId: 'app.droidex', name: 'DROIDEX', level: 'full' } as const;
  await assert.rejects(computerUse.setLevel(droidex), /never use/);
  await assert.rejects(
    computerUse.requestAccess(CHAT, { app: 'DROIDEX', level: 'full', reason: '' }),
    /never use/,
  );
  assert.deepEqual([cards, acted()], [[], []]);
});

test('a ref only reaches the app the call names', async (t) => {
  const { computerUse, acted } = setup(t, 'proceed_once');
  await computerUse.run(CHAT, { action: 'read', app: 'Safari' });
  await assert.rejects(
    computerUse.run(CHAT, { action: 'click', app: 'Notes', ref: 'e1' }),
    /not in the latest read of Notes/,
  );
  await computerUse.run(CHAT, { action: 'read', app: 'Notes' });
  await computerUse.run(CHAT, { action: 'click', app: 'Notes', ref: 'e1' });
  assert.equal(acted().at(-1), 'click @com.apple.Notes:e1');
});

test('a read names the other windows and stays with the one the agent chose', async (t) => {
  const { computerUse, acted } = setup(t);
  const read = (window?: string) =>
    computerUse.run(CHAT, { action: 'read', app: 'Safari', window });
  assert.match(String(await read()), /Other windows: com\.apple\.Safari-2 "Second"/);
  await read('com.apple.Safari-2');
  await read();
  assert.equal(acted().at(-1), 'snapshot --compact --window-id com.apple.Safari-2');
  await assert.rejects(read('com.apple.Notes'), /no window com\.apple\.Notes/);
});

test('access the user allows is kept for every chat, and a refusal changes nothing', async (t) => {
  const access = { app: 'Notes', level: 'click', reason: 'Tidy the notes' } as const;
  const no = setup(t);
  await no.computerUse.requestAccess(CHAT, access);
  assert.deepEqual((await no.computerUse.apps()).proposed, []);
  await no.computerUse.run(CHAT, { action: 'read', app: 'Notes' });
  assert.equal(no.cards.length, 2);

  const yes = setup(t, 'proceed_always');
  await yes.computerUse.requestAccess(CHAT, access);
  await yes.computerUse.run('chat-2', { action: 'read', app: 'Notes' });
  await yes.computerUse.run('chat-2', { action: 'click', app: 'Notes', ref: 'e1' });
  assert.deepEqual(yes.cards, ['Let agents read and click in Notes\nTidy the notes']);
});

test('access asked for in a stopped turn waits in Settings', async (t) => {
  const { computerUse } = setup(t, 'cancel');
  await computerUse.requestAccess(CHAT, { app: 'Notes', level: 'click', reason: 'Tidy the notes' });
  const [proposal] = (await computerUse.apps()).proposed;
  // Settings sends an accepted app back as it came, and nothing more is saved.
  assert.deepEqual(proposal, {
    bundleId: 'com.apple.Notes',
    name: 'Notes',
    level: 'click',
    reason: 'Tidy the notes',
    agent: 'Claude Code',
  });
  await computerUse.setLevel({ bundleId: 'com.apple.Notes', name: 'Notes', level: 'click' });
  assert.deepEqual((await computerUse.apps()).proposed, []);
});
