import assert from 'node:assert/strict';
import test from 'node:test';
import {
  descendantsOf,
  listProcesses,
  parseElapsedSeconds,
  parsePsTable,
  parseWindowsProcessJson,
} from './processTree.js';

// `etime` values are real macOS `ps` shapes: mm:ss, hh:mm:ss, and one
// multi-day dd-hh:mm:ss.
const TABLE = [
  '    1     0 21:12:36 /sbin/launchd',
  '  500     1 05:12 /Applications/DROIDEX.app/Contents/MacOS/DROIDEX',
  '  600   500 1-02:03:04 /usr/local/bin/droid exec --input-format stream-jsonrpc',
  '  700   600 00:45:10 /bin/zsh -c npm run dev',
  '  800   700 11:40 node /w/node_modules/.bin/vite',
  '  900     1 15:00 unrelated',
].join('\n');

test('parsePsTable reads pid, ppid, elapsed seconds and command, and descendantsOf walks under the roots only', () => {
  const rows = parsePsTable(TABLE, 10_000);
  assert.equal(rows.length, 6);
  assert.deepEqual(rows[4], {
    pid: 800,
    ppid: 700,
    startedAt: 10_000 - 700 * 1000,
    command: 'node /w/node_modules/.bin/vite',
  });
  assert.deepEqual(
    descendantsOf(rows, [600]).map((r) => r.pid),
    [700, 800],
  );
  assert.deepEqual(descendantsOf(rows, [999]), []);
});

test('parseElapsedSeconds parses mm:ss, hh:mm:ss and dd-hh:mm:ss, and nothing else', () => {
  assert.equal(parseElapsedSeconds('11:40'), 700);
  assert.equal(parseElapsedSeconds('21:12:36'), 76_356);
  assert.equal(parseElapsedSeconds('1-02:03:04'), 93_784);
  assert.equal(parseElapsedSeconds('not-a-time'), null);
});

test('Windows process inventory uses PowerShell CIM and preserves start identity', async () => {
  const payload = JSON.stringify([
    { pid: 500, ppid: 4, startedAt: 20_000, command: 'DROIDEX.exe' },
    { pid: 600, ppid: 500, startedAt: 25_000, command: 'droid.exe exec' },
  ]);
  assert.deepEqual(parseWindowsProcessJson(payload), [
    { pid: 500, ppid: 4, startedAt: 20_000, command: 'DROIDEX.exe' },
    { pid: 600, ppid: 500, startedAt: 25_000, command: 'droid.exe exec' },
  ]);
  assert.deepEqual(
    parseWindowsProcessJson(
      JSON.stringify([{ pid: 500, ppid: 4, startedAt: null, command: 'DROIDEX.exe' }]),
    ),
    [],
  );

  const calls: string[][] = [];
  const rows = await listProcesses(
    (file, args) => {
      calls.push([file, ...args]);
      return Promise.resolve(payload);
    },
    () => 0,
    undefined,
    'win32',
  );

  assert.equal(calls[0]?.[0], 'powershell.exe');
  assert.match(calls[0]?.join(' ') ?? '', /Get-CimInstance Win32_Process/);
  assert.equal(rows[1]?.pid, 600);
});
