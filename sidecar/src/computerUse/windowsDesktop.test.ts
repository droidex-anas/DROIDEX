import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { AppLevels, isPartOfSystem, isUserOnlyApp } from './appLevels.js';
import { WindowsDesktop } from './windowsDesktop.js';
import { parseKeyChord } from './windowsKeys.js';
import { WINDOWS_ACT_SCRIPT, WINDOWS_READ_SCRIPT } from './windowsUiaScript.js';

const CHAT = 'chat-1';
const TARGET = 'C:\\Start Menu\\Notepad.lnk';
const HOSTILE = [
  '"; calc.exe; #',
  "'; calc.exe; '",
  '$(whoami)',
  '`whoami`',
  "'@\r\ncalc.exe\n",
  '--app=cmd',
  'Zoë 日本語 🎉\u2028',
];

interface Call {
  args: string[];
  stdin: string;
  request: Record<string, unknown>;
}

// Stands in for PowerShell: it logs its arguments and stdin, and answers as the script would.
function setup(t: TestContext, answer?: string) {
  const folder = mkdtempSync(join(tmpdir(), 'droidex-windows-desktop-'));
  const log = join(folder, 'calls');
  const script = join(folder, 'powershell.cjs');
  writeFileSync(log, '');
  writeFileSync(
    script,
    `const fs = require('node:fs');
const stdin = fs.readFileSync(0, 'utf8');
const request = JSON.parse(stdin);
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({ args: process.argv.slice(2), stdin, request }) + '\\n');
const ref = 'e' + (request.lastRef + 1);
const snapshot = {
  snapshot_id: request.snapshotId,
  app: 'notepad',
  window: { id: 'w-7' },
  tree: { role: 'window', children: [{ role: 'button', name: 'Save', ref_id: '@' + request.snapshotId + ':' + ref }] },
  refs: { [ref]: { runtimeId: [42, request.lastRef], hwnd: 7, bounds: { x: 140, y: 90, width: 20, height: 20 }, role: 'button', name: 'Save' } },
};
const data = { snapshot, 'list-windows': [] }[request.op] ?? {};
process.stdout.write(${JSON.stringify(answer ?? null)} ?? JSON.stringify({ ok: true, data }));
`,
  );
  const desktop = new WindowsDesktop(
    [process.execPath, script],
    () => ({ look: 'droidex' }),
    () => Promise.resolve([{ name: 'Notepad', bundleId: 'notepad', target: TARGET }]),
  );
  t.after(async () => {
    await desktop.close();
    rmSync(folder, { recursive: true, force: true });
  });
  const calls = () =>
    readFileSync(log, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line) as Call);
  const read = async (...args: string[]) => {
    const data = await desktop.run(CHAT, ['snapshot', '--compact', ...args]);
    return (data as { snapshot_id: string }).snapshot_id;
  };
  return { desktop, calls, read };
}

const argvOf = (script: string) => [
  ...['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand'],
  Buffer.from(script, 'utf16le').toString('base64'),
];

test('what a call holds reaches PowerShell only as JSON on stdin, intact', async (t) => {
  const { desktop, calls, read } = setup(t);
  const ref = `@${await read('--window-id', 'w-7')}:e1`;
  for (const text of HOSTILE) {
    const before = calls().length;
    await desktop.run(CHAT, ['type', ref, '--stdin'], { input: text });
    await desktop.run(CHAT, ['select', ref, '--', text]);
    await desktop.run(CHAT, ['launch', `--app=${text}`]);
    await desktop.windows(text);
    const made = calls().slice(before);
    assert.deepEqual(
      made.map(({ request }) => request.text ?? request.app),
      [text, text, text, text],
    );
    // An app that is not installed gives Windows nothing to open.
    assert.equal(made[2].request.target, undefined);
    assert.deepEqual(
      made.map(({ args }) => args),
      [WINDOWS_ACT_SCRIPT, WINDOWS_ACT_SCRIPT, WINDOWS_ACT_SCRIPT, WINDOWS_READ_SCRIPT].map(argvOf),
    );
    for (const { stdin } of made) assert.match(stdin, /^[\x20-\x7e]*$/);
  }
  await desktop.run(CHAT, ['launch', '--app', 'notepad']);
  assert.equal(calls().at(-1)?.request.target, TARGET);
  await assert.rejects(desktop.screenshot('w-7; calc.exe', 'png'));
});

test('the scripts fit on a Windows command line', () => {
  for (const script of [WINDOWS_READ_SCRIPT, WINDOWS_ACT_SCRIPT])
    assert.ok(argvOf(script).join(' ').length < 32_500);
});

test('key chords become virtual keys, and anything else is refused', async (t) => {
  const chords = {
    'cmd+s': [0x11, 0x53],
    'Ctrl+Shift+P': [0x11, 0x10, 0x50],
    'cmd+ctrl+a': [0x11, 0x41],
    return: [0x0d],
    'alt+f4': [0x12, 0x73],
    f12: [0x7b],
    'win+/': [0x5b, 0xbf],
  };
  for (const [chord, keys] of Object.entries(chords)) assert.deepEqual(parseKeyChord(chord), keys);
  for (const chord of ['', 'ctrl', 'ctrl+', 'a+b', 'f13', 'hyper+a', 'ctrl+calc', 'é'])
    assert.throws(() => parseKeyChord(chord), /is not a key/, chord);

  const { desktop, calls } = setup(t);
  await assert.rejects(desktop.run(CHAT, ['press', '--app', 'notepad', '--', 'nope']));
  await desktop.run(CHAT, ['press', '--app', 'notepad', '--', 'cmd+s']);
  assert.deepEqual(
    calls().map(({ request }) => request),
    [{ op: 'press', app: 'notepad', keys: [0x11, 0x53] }],
  );
});

test('a ref stands for the element of its own read, chat and app, until the chat ends', async (t) => {
  const { desktop, calls, read } = setup(t);
  const id = await read('--window-id', 'w-7');
  // Reading a part adds to the snapshot, so the refs from before still work.
  assert.equal(await read('--app', 'notepad', '--root', `@${id}:e1`), id);
  for (const [ref, runtimeId] of [
    ['e1', [42, 0]],
    ['e2', [42, 1]],
  ] as const) {
    await desktop.run(CHAT, ['click', `@${id}:${ref}`]);
    const element = calls().at(-1)?.request.element as Record<string, unknown>;
    assert.deepEqual([element.runtimeId, element.app], [runtimeId, 'notepad']);
  }

  const frame = { id: 'w-7', bounds: { x: 100, y: 50, width: 200, height: 100 } };
  const point = await desktop.pointInWindow(CHAT, `@${id}:e1`, frame);
  assert.deepEqual(point, { x: 0.25, y: 0.5, look: 'droidex' });
  const elsewhere = { id: 'w-8', bounds: { x: 900, y: 50, width: 200, height: 100 } };
  assert.equal(await desktop.pointInWindow(CHAT, `@${id}:e1`, elsewhere), null);

  const made = calls().length;
  const stale = { code: 'STALE_REF' };
  await assert.rejects(desktop.run('chat-2', ['click', `@${id}:e1`]), stale);
  await assert.rejects(desktop.run(CHAT, ['click', '@other:e1']), stale);
  await desktop.end(CHAT);
  await assert.rejects(desktop.run(CHAT, ['click', `@${id}:e1`]), stale);
  assert.equal(await desktop.pointInWindow(CHAT, `@${id}:e1`, frame), null);
  assert.equal(calls().length, made);
});

test('a step that waits its turn does not run once its chat has closed', async (t) => {
  const { desktop, calls } = setup(t);
  const press = ['press', '--app', 'notepad', '--', 'return'];
  const first = desktop.run('chat-2', press);
  const waiting = assert.rejects(desktop.run(CHAT, press), { code: 'SESSION_ENDED' });
  await desktop.end(CHAT);
  await Promise.all([first, waiting]);
  assert.equal(calls().length, 1);
});

test('a refusal by Windows keeps its code, and a broken answer never shows the script', async (t) => {
  const refused = setup(
    t,
    JSON.stringify({ ok: false, error: { code: 'PERM_DENIED', message: 'Access is denied' } }),
  );
  await assert.rejects(refused.desktop.listApps(), {
    code: 'PERM_DENIED',
    message: 'Access is denied',
  });
  await assert.rejects(setup(t, '{"ok":tr').desktop.listApps(), { code: 'BAD_ANSWER' });
  const missing = new WindowsDesktop('/nonexistent/powershell.exe', () => ({ look: 'droidex' }));
  await assert.rejects(missing.listApps(), (error: Error) => error.message.length < 100);
});

test('Windows has its own off-limits apps and levels, and macOS keeps its own', (t) => {
  const folder = mkdtempSync(join(tmpdir(), 'droidex-windows-levels-'));
  t.after(() => {
    rmSync(folder, { recursive: true, force: true });
  });
  for (const app of ['consent', 'CredentialUIBroker', 'lockapp', 'logonui', 'droidex', 'electron'])
    assert.deepEqual([isUserOnlyApp(app, 'win32'), isUserOnlyApp(app, 'darwin')], [true, false]);
  assert.deepEqual(
    [isPartOfSystem('cmd', 'win32'), isPartOfSystem('cmd', 'darwin')],
    [true, false],
  );

  const levels = new AppLevels(join(folder, 'windows.json'), 'win32');
  const mac = new AppLevels(join(folder, 'mac.json'), 'darwin');
  void levels.setOthers('full');
  void mac.setOthers('full');
  for (const app of 'systemsettings cmd powershell pwsh WindowsTerminal regedit taskmgr control applicationframehost'.split(
    ' ',
  ))
    assert.deepEqual([levels.of(app), mac.of(app)], ['ask', 'full'], app);
  for (const app of ['chrome', 'msedge', 'firefox', 'brave', 'arc'])
    assert.deepEqual([levels.of(app), mac.of(app)], ['read', 'full'], app);
  assert.equal(levels.of('notepad'), 'full');
});
