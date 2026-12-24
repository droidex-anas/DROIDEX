import assert from 'node:assert/strict';
import test from 'node:test';
import { isSafeNativeSessionId, parseNativeSessionLookup } from './nativeSessionQuery';

const UUID_A = '11111111-2222-3333-4444-555555555555';
const UUID_V7 = '019d3e87-9c1c-7410-9657-e5c3bb318015';
const OPENCODE_ID = 'ses_2c011f404ffe821A207W18ZIX0';

test('parseNativeSessionLookup parses bare IDs across harnesses', () => {
  assert.deepEqual(parseNativeSessionLookup(UUID_A), {
    nativeSessionId: UUID_A,
    source: 'id',
  });
  assert.deepEqual(parseNativeSessionLookup(`  "${UUID_V7}"  `), {
    nativeSessionId: UUID_V7,
    source: 'id',
  });
  assert.deepEqual(parseNativeSessionLookup(OPENCODE_ID), {
    nativeSessionId: OPENCODE_ID,
    source: 'id',
  });
  assert.deepEqual(parseNativeSessionLookup(`rollout-2026-03-30T11-12-40-${UUID_V7}.jsonl`), {
    nativeSessionId: UUID_V7,
    provider: 'codex',
    source: 'id',
  });
});

test('parseNativeSessionLookup parses resume commands for every supported harness without executing anything', () => {
  const cases: Array<[string, { nativeSessionId: string; provider: string }]> = [
    [`claude --resume ${UUID_A}`, { nativeSessionId: UUID_A, provider: 'claude' }],
    [`claude -r ${UUID_A}`, { nativeSessionId: UUID_A, provider: 'claude' }],
    [`claude --resume=${UUID_A}`, { nativeSessionId: UUID_A, provider: 'claude' }],
    [
      `$ claude --dangerously-skip-permissions --resume "${UUID_A}"`,
      { nativeSessionId: UUID_A, provider: 'claude' },
    ],
    [`codex resume ${UUID_V7}`, { nativeSessionId: UUID_V7, provider: 'codex' }],
    [`codex --yolo resume ${UUID_V7}`, { nativeSessionId: UUID_V7, provider: 'codex' }],
    [`codex --resume=${UUID_V7}`, { nativeSessionId: UUID_V7, provider: 'codex' }],
    [`droid --resume ${UUID_A}`, { nativeSessionId: UUID_A, provider: 'droid' }],
    [`droid -r ${UUID_A}`, { nativeSessionId: UUID_A, provider: 'droid' }],
    [`droid --resume=${UUID_A}`, { nativeSessionId: UUID_A, provider: 'droid' }],
    [`opencode --session ${OPENCODE_ID}`, { nativeSessionId: OPENCODE_ID, provider: 'opencode' }],
    [`opencode -s ${OPENCODE_ID}`, { nativeSessionId: OPENCODE_ID, provider: 'opencode' }],
    [`opencode --session=${OPENCODE_ID}`, { nativeSessionId: OPENCODE_ID, provider: 'opencode' }],
    [`/usr/local/bin/claude --resume ${UUID_A}`, { nativeSessionId: UUID_A, provider: 'claude' }],
  ];

  for (const [input, expected] of cases) {
    assert.deepEqual(parseNativeSessionLookup(input), {
      ...expected,
      source: 'command',
    });
  }
});

test('parseNativeSessionLookup ignores normal search text and rejects unsafe IDs', () => {
  assert.equal(parseNativeSessionLookup(''), null);
  assert.equal(parseNativeSessionLookup('fix sidebar search'), null);
  assert.equal(parseNativeSessionLookup('claude --resume'), null);
  assert.equal(parseNativeSessionLookup('codex resume --last'), null);
  assert.equal(parseNativeSessionLookup('claude --resume ../etc/passwd'), null);
  assert.equal(parseNativeSessionLookup('claude --resume "abc; rm -rf /"'), null);
  assert.equal(parseNativeSessionLookup('short-id'), null);

  assert.equal(isSafeNativeSessionId(UUID_A), true);
  assert.equal(isSafeNativeSessionId(OPENCODE_ID), true);
  assert.equal(isSafeNativeSessionId('../escape'), false);
  assert.equal(isSafeNativeSessionId('a/b'), false);
  assert.equal(isSafeNativeSessionId(''), false);
});
