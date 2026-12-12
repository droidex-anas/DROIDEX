import assert from 'node:assert/strict';
import test from 'node:test';

import { parsePortRange, portRangeEnv, PortRanges } from './portRanges.js';

test('port blocks are disjoint, skip saved ranges, and can be reclaimed', () => {
  const ranges = new PortRanges();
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
