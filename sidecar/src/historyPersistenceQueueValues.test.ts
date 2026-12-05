import assert from 'node:assert/strict';
import test from 'node:test';

import { estimatePersistedEventMetadataBytes } from './historyPersistenceQueueValues.js';

function metadata(overrides: Partial<Parameters<typeof estimatePersistedEventMetadataBytes>[0]>) {
  return {
    id: 'event',
    sourceSessionId: 'provider',
    appSessionId: 'app',
    kind: 'text',
    ts: 123,
    ...overrides,
  };
}

test('event metadata byte estimates exactly match JSON for edge-case strings and timestamps', () => {
  const values = [
    metadata({ id: `before${String.fromCharCode(0xd800)}after` }),
    metadata({ id: `before${String.fromCharCode(0xdc00)}after` }),
    metadata({ sourceSessionId: `pair ${String.fromCharCode(0xd83d, 0xde00)}` }),
    metadata({ ts: Number.NaN }),
    metadata({ ts: Number.POSITIVE_INFINITY }),
    metadata({ ts: Number.NEGATIVE_INFINITY }),
  ];

  for (const value of values) {
    assert.equal(
      estimatePersistedEventMetadataBytes(value),
      Buffer.byteLength(JSON.stringify(value), 'utf8') + 64,
    );
  }
});
