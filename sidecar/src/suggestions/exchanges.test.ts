import assert from 'node:assert/strict';
import test from 'node:test';
import type { TranscriptEvent } from '@droidex/protocol';
import { exchangesIn } from './exchanges.js';

const event = (event: Partial<TranscriptEvent>) =>
  ({ role: 'primary', kind: 'text', ...event }) as TranscriptEvent;

test('earlier turns are read as prompts and final replies, without one that may hold a secret', () => {
  const events = [
    event({ author: 'user', kind: 'text', text: 'Fix the cart.' }),
    event({ kind: 'text', text: 'Let me look.' }),
    event({ kind: 'tool_call' }),
    event({ role: 'worker', kind: 'text', text: 'From a subagent.' }),
    event({ kind: 'text', text: 'The cart ' }),
    event({ kind: 'text', text: 'is fixed.' }),
    event({ author: 'user', kind: 'text', text: 'The password is hunter22.' }),
    event({ kind: 'text', text: 'Thanks.' }),
  ];
  assert.deepEqual(exchangesIn(events), [{ prompt: 'Fix the cart.', reply: 'The cart is fixed.' }]);
});
