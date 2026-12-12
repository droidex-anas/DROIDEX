import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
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
  assert.equal(ranges.reserve('saved', saved), true);
  assert.equal(ranges.reserve('overlap', { start: 4114, end: 4120 }), false);
  assert.deepEqual(portRangeEnv(ranges.allocate('first')), {
    DROIDEX_PORT_RANGE: '4120-4129',
    DROIDEX_PORT_START: '4120',
    DROIDEX_PORT_END: '4129',
  });
  assert.deepEqual(ranges.allocate('second'), { start: 4130, end: 4139 });
  ranges.release('first');
  assert.deepEqual(ranges.allocate('third'), { start: 4120, end: 4129 });
  ranges.release('saved');
  assert.deepEqual(ranges.allocate('saved', saved), saved);
  assert.equal(parsePortRange('4199-4100'), undefined);
  assert.equal(parsePortRange('65535-65536'), undefined);
});

test('independent allocators exclude overlapping claims and reclaim a dead owner', async (t) => {
  const dir = await leaseDirectory(t);
  const first = new PortRanges(dir);
  const second = new PortRanges(dir);
  assert.deepEqual(first.allocate('same-task'), { start: 4100, end: 4109 });
  assert.equal(second.reserve('overlap', { start: 4099, end: 4101 }), false);
  assert.deepEqual(second.allocate('same-task'), { start: 4110, end: 4119 });
  first.release('same-task');

  const owner = spawn(process.execPath, ['-e', ''], { stdio: 'ignore' });
  const pid = owner.pid;
  assert.ok(pid);
  await once(owner, 'exit');
  const abandoned = `4100-4109.${pid}.${randomUUID()}`;
  await writeFile(join(dir, abandoned), '');
  assert.deepEqual(second.allocate('reclaimed'), { start: 4100, end: 4109 });
  assert.ok(!(await readdir(dir)).includes(abandoned));
  second.release('same-task');
  second.release('reclaimed');
  assert.deepEqual(await readdir(dir), []);
});
