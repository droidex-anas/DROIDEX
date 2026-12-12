import assert from 'node:assert/strict';
import test from 'node:test';
import {
  descendantsOf,
  parseElapsedSeconds,
  parsePsTable,
  parseStartTimestamp,
  sameProcess,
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

test('parseStartTimestamp and parsePsTable read stable ps lstart rows', () => {
  const expectedA = new Date(2026, 3, 3, 9, 20, 26).getTime();
  const expectedB = new Date(2026, 3, 13, 14, 5, 9).getTime();
  assert.equal(parseStartTimestamp('Fri Apr  3 09:20:26 2026'), expectedA);
  assert.equal(parseStartTimestamp('Mon Apr 13 14:05:09 2026'), expectedB);
  assert.equal(parseStartTimestamp('not-a-date'), null);

  const lstartTable = [
    '  700   600 Fri Apr  3 09:20:26 2026 /bin/zsh -c npm run dev',
    '  800   700 Mon Apr 13 14:05:09 2026 node /w/node_modules/.bin/vite',
  ].join('\n');
  const rows = parsePsTable(lstartTable, 999_999);
  assert.deepEqual(rows, [
    { pid: 700, ppid: 600, startedAt: expectedA, command: '/bin/zsh -c npm run dev' },
    { pid: 800, ppid: 700, startedAt: expectedB, command: 'node /w/node_modules/.bin/vite' },
  ]);
});

test('sameProcess rejects quick PID reuse with another command and tolerates 1.1s rounding drift', () => {
  const expected = { startedAt: 100_000, command: 'npm run dev' };
  assert.equal(
    sameProcess(expected, { startedAt: 100_900, command: 'unrelated-process' }),
    false,
    'replacement process 900ms later on the same PID must not match',
  );
  assert.equal(
    sameProcess(expected, { startedAt: 100_900, command: '/bin/zsh -c unrelated-process' }),
    false,
  );
  assert.equal(
    sameProcess(expected, { startedAt: 101_100, command: 'npm run dev' }),
    true,
    'same process with 1.1s ps rounding and sampling delay must match',
  );
  assert.equal(
    sameProcess(expected, { startedAt: 101_100, command: '/bin/zsh -c npm run dev' }),
    true,
    'shell-wrapped command for the same process must match',
  );
  assert.equal(sameProcess(expected, { startedAt: 102_500, command: 'npm run dev' }), false);
});
