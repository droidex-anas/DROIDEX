import assert from 'node:assert/strict';
import test from 'node:test';
import type { TranscriptEvent } from '@droidex/protocol';
import { exchangesIn, lastExchangeIn } from './exchanges.js';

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

test('the last turn is read with its final reply, unless DROIDEX asked for it', () => {
  const turn = [
    event({ author: 'user', text: 'Fix the cart.' }),
    event({ text: 'Let me look.' }),
    event({ kind: 'tool_call' }),
    event({ text: 'Fixed. Shall I commit?' }),
  ];
  const reply = 'Fixed. Shall I commit?';
  assert.deepEqual(lastExchangeIn(turn), { prompt: 'Fix the cart.', reply });
  assert.deepEqual(lastExchangeIn(turn.slice(1)), { prompt: '', reply }, 'after a long turn');
  const autoFix = event({ author: 'user', text: 'Auto-fix PR https://github.com/a/b/pull/1' });
  assert.equal(lastExchangeIn([...turn, autoFix, event({ text: 'Done.' })]), undefined);
});
