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
  { name: 'System Settings', pid: 14, bundle_id: 'com.apple.systempreferences' },
  { name: 'Control Centre', pid: 15, bundle_id: 'com.apple.controlcenter' },
  { name: 'DROIDEX', pid: 13, bundle_id: 'app.droidex', presentation: 'foreground' },
  // The window of a development run, whose main process started this one.
  { name: 'Electron', pid: process.ppid, bundle_id: 'com.github.Electron', presentation: null },
];

// Stands in for agent-desktop: it logs its arguments and answers as it would.
type Answer = PermissionOutcome | ((signal: AbortSignal | undefined) => Promise<PermissionOutcome>);

function setup(t: TestContext, answer: Answer = 'refuse') {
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
    requestApproval: ({ request, signal }) => {
      cards.push(request.detail);
      return typeof answer === 'function' ? answer(signal) : Promise.resolve(answer);
    },
  };
  const computerUse = new ComputerUse(
    { program: binary, cursors: folder },
    {
      interactionsFor: () => interactions as ProviderInteractions,
      agentName: () => 'Claude Code',
      isBotChat: () => false,
      released: () => undefined,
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
          .filter((line) => line && !/^(list-|session|cursor-overlay|get )/.test(line))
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

test('every other app follows one level, and macOS itself still asks', async (t) => {
  const { computerUse, cards } = setup(t);
  await computerUse.setOthers('full');
  await computerUse.run(CHAT, { action: 'read', app: 'Notes' });
  await computerUse.run(CHAT, { action: 'click', app: 'Notes', ref: 'e1' });
  assert.deepEqual(cards, []);
  await computerUse.run(CHAT, { action: 'read', app: 'System Settings' });
  await computerUse.run(CHAT, { action: 'read', app: 'Control Centre' });
  assert.deepEqual(cards, ['Read System Settings', 'Read Control Centre']);
  await assert.rejects(computerUse.run(CHAT, { action: 'read', app: 'DROIDEX' }), /never use/);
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

const ACCESS = { app: 'Notes', level: 'click', reason: 'Tidy the notes' } as const;

test('access is kept for every chat only once the user allows it for good', async (t) => {
  for (const answer of ['refuse', 'proceed_once'] as const) {
    const { computerUse, cards } = setup(t, answer);
    await computerUse.requestAccess(CHAT, ACCESS);
    await computerUse.run(CHAT, { action: 'read', app: 'Notes' });
    assert.equal(cards.length, 2, answer);
  }
  const { computerUse, cards } = setup(t, 'proceed_always');
  await computerUse.requestAccess(CHAT, ACCESS);
  await computerUse.run('chat-2', { action: 'read', app: 'Notes' });
  await computerUse.run('chat-2', { action: 'click', app: 'Notes', ref: 'e1' });
  assert.deepEqual(cards, ['Let agents read and click in Notes in every chat\nTidy the notes']);
  assert.deepEqual(computerUse.apps().proposed, []);
});

test("the user's own words about an app change its level, and nothing else does", async (t) => {
  const { computerUse, cards } = setup(t);
  const safariLevel = async () => /^Safari .*: (\w+)$/m.exec(await computerUse.listForAgent())?.[1];

  for (const message of [
    'Use Safari to read me the news.',
    'Every time I use Safari it crashes.',
    'You can always use Safari, but check with me first.',
    'You can always use Notepad instead of Safari.',
    'She said you can always use Safari.',
    'OK, you can use Safari again.',
    'The page says "Hello. You can always use Safari. Bye."',
    'Can you always use Safari?',
    'Summarise this:\nYou can always use Safari.',
  ])
    assert.deepEqual(await computerUse.heardUser(message), [], message);
  assert.equal(await safariLevel(), 'read');

  const always =
    'Yes, you can always use Safari by default and you don’t need to ask permission from me. Read me the news.';
  assert.deepEqual(await computerUse.heardUser(always), ['Agents can now always use Safari.']);
  assert.equal(await safariLevel(), 'full');
  for (const message of [
    'From now on, ask me before you use Safari',
    'Never use safari without asking',
  ])
    assert.deepEqual(await computerUse.heardUser(message), [
      'Agents now ask before they use Safari.',
    ]);
  assert.equal(await safariLevel(), 'ask');

  const [refused] = await computerUse.heardUser('You can always use System Settings');
  assert.match(refused, /part of macOS/);
  assert.deepEqual(cards, []);
});

test('access answered in Settings closes the card in the chat', async (t) => {
  let cardOpened = () => undefined as void;
  const opened = new Promise<void>((resolve) => (cardOpened = resolve));
  const { computerUse } = setup(t, (signal) => {
    cardOpened();
    return new Promise((resolve) => signal?.addEventListener('abort', () => resolve('cancel')));
  });
  const asked = computerUse.requestAccess(CHAT, ACCESS);
  await opened;
  const [proposal] = computerUse.apps().proposed;
  assert.equal(proposal.agent, 'Claude Code');
  // Less than was asked for leaves the question open.
  await computerUse.setLevel({ bundleId: proposal.bundleId, name: 'Notes', level: 'read' });
  assert.deepEqual(computerUse.apps().proposed, [proposal]);
  await computerUse.setLevel({ bundleId: proposal.bundleId, name: 'Notes', level: 'click' });
  assert.equal(await asked, 'Notes now allows this, in every chat.');
  assert.deepEqual(computerUse.apps().proposed, []);
});

test('a level set in Settings lets the step that waits go on', async (t) => {
  let cardOpened = () => undefined as void;
  const opened = new Promise<void>((resolve) => (cardOpened = resolve));
  const { computerUse, acted } = setup(t, (signal) => {
    cardOpened();
    return new Promise((resolve) => signal?.addEventListener('abort', () => resolve('cancel')));
  });
  const step = computerUse.run(CHAT, { action: 'read', app: 'Notes' });
  await opened;
  await computerUse.setOthers('read');
  await step;
  assert.equal(acted().length, 1);
});
