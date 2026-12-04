import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { BRIDGE_PROTOCOL_VERSION } from '../packages/protocol/src/events';
import { readBridgeProtocolVersion } from './readBridgeProtocolVersion.mjs';

test('release verifier reads the canonical bridge protocol version', (t) => {
  assert.equal(readBridgeProtocolVersion(), BRIDGE_PROTOCOL_VERSION);

  const directory = mkdtempSync(join(tmpdir(), 'droidex-bridge-protocol-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  assert.throws(
    () => readBridgeProtocolVersion(join(directory, 'missing-events.ts')),
    /Unable to read bridge protocol source/,
  );

  const malformedPath = join(directory, 'events.ts');
  writeFileSync(malformedPath, 'export const BRIDGE_PROTOCOL_VERSION = "11" as const;\n');
  assert.throws(
    () => readBridgeProtocolVersion(malformedPath),
    /Unable to parse exactly one BRIDGE_PROTOCOL_VERSION declaration/,
  );
});
