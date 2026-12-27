import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { parsePortRange, portRangeEnv, PortRanges } from './portRanges.js';

async function leaseDirectory(t: test.TestContext) {
  const dir = await mkdtemp(join(tmpdir(), 'worker-port-leases-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

test('port blocks are disjoint, skip saved ranges, and can be reclaimed', async (t) => {
  const ranges = new PortRanges(await leaseDirectory(t));
  const saved = parsePortRange('4105-4114');
  assert.ok(saved);
  assert.equal(await ranges.reserve('saved', saved), true);
  assert.equal(await ranges.reserve('overlap', { start: 4114, end: 4120 }), false);
  assert.deepEqual(portRangeEnv(await ranges.allocate('first')), {
    DROIDEX_PORT_RANGE: '4120-4129',
    DROIDEX_PORT_START: '4120',
    DROIDEX_PORT_END: '4129',
  });
  assert.deepEqual(await ranges.allocate('second'), { start: 4130, end: 4139 });
  ranges.release('first');
  assert.deepEqual(await ranges.allocate('third'), { start: 4120, end: 4129 });
  ranges.release('saved');
  assert.deepEqual(await ranges.allocate('saved', saved), saved);
  assert.equal(parsePortRange('4199-4100'), undefined);
  assert.equal(parsePortRange('65535-65536'), undefined);
});

test('independent allocators exclude overlapping claims and reclaim a dead owner', async (t) => {
  const dir = await leaseDirectory(t);
  const first = new PortRanges(dir);
  const second = new PortRanges(dir);
  assert.deepEqual(await first.allocate('same-task'), { start: 4100, end: 4109 });
  assert.equal(await second.reserve('overlap', { start: 4099, end: 4101 }), false);
  assert.deepEqual(await second.allocate('same-task'), { start: 4110, end: 4119 });
  first.release('same-task');

  const owner = spawn(process.execPath, ['-e', ''], { stdio: 'ignore' });
  const pid = owner.pid;
  assert.ok(pid);
  await once(owner, 'exit');
  const abandoned = `4100-4109.${pid}.${randomUUID()}`;
  await writeFile(join(dir, abandoned), '');
  assert.deepEqual(await second.allocate('reclaimed'), { start: 4100, end: 4109 });
  assert.ok(!(await readdir(dir)).includes(abandoned));
  second.release('same-task');
  second.release('reclaimed');
  assert.deepEqual(await readdir(dir), []);
});

test('default leases are shared by processes with different temporary directories', async (t) => {
  const home = await leaseDirectory(t);
  const otherTmp = join(home, 'other-tmp');
  await mkdir(otherTmp);
  const script = `
    import { PortRanges } from ${JSON.stringify(new URL('./portRanges.ts', import.meta.url).href)};
    const ranges = new PortRanges();
    const held = await ranges.reserve('worker', { start: 21800, end: 21809 });
    if (held !== (process.argv[1] === 'hold')) process.exit(1);
    if (held) {
      console.log('ready');
      process.stdin.resume();
      process.stdin.on('end', () => ranges.release('worker'));
    }
  `;
  const launch = (tmp: string, mode: string) =>
    spawn(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', script, mode], {
      env: { ...process.env, HOME: home, USERPROFILE: home, TMPDIR: tmp, TEMP: tmp },
      stdio: ['pipe', 'pipe', 'inherit'],
    });
  const first = launch(home, 'hold');
  const exited = once(first, 'exit');
  try {
    await Promise.race([
      once(first.stdout, 'data'),
      exited.then(([code]) => assert.fail(`lease owner exited with ${String(code)}`)),
    ]);
    const second = launch(otherTmp, 'check');
    assert.deepEqual(await once(second, 'exit'), [0, null]);
  } finally {
    first.stdin.end();
    await exited;
  }
});

test('a surviving listener on any address prevents reuse of a dead owner’s range', async (t) => {
  const dir = await leaseDirectory(t);
  const owner = spawn(process.execPath, ['-e', ''], { stdio: 'ignore' });
  const pid = owner.pid;
  assert.ok(pid);
  await once(owner, 'exit');
  const ranges = new PortRanges(dir);
  for (const host of ['127.0.0.1', '::1', '0.0.0.0', '::']) {
    const server = createServer();
    try {
      server.listen({ host, port: 0 });
      await once(server, 'listening');
      const address = server.address();
      assert.ok(address && typeof address !== 'string');
      const range = { start: address.port - 1, end: address.port };
      const abandoned = join(dir, `${range.start}-${range.end}.${pid}.${randomUUID()}`);
      await writeFile(abandoned, '');
      assert.notDeepEqual(await ranges.allocate(host, range), range);
    } finally {
      if (server.listening) {
        server.close();
        await once(server, 'close');
      }
      ranges.release(host);
    }
  }
});
