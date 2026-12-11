import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';

import { createSecretsChannel, type SecretsChannelProcess } from './secretsChannel.js';

test('concurrent requests each take the answer sent for their own id', async () => {
  const sent: { id: string; op: { kind: string } }[] = [];
  const main = Object.assign(new EventEmitter(), {
    connected: true,
    send: (message: { id: string; op: { kind: string } }) => {
      sent.push(message);
      return true;
    },
  });
  const channel = createSecretsChannel(main as unknown as SecretsChannelProcess);

  const list = channel.request({ kind: 'list' });
  const values = channel.request({ kind: 'take-values', requestId: 'run-1' });
  const [listMessage, valuesMessage] = sent;
  assert.ok(listMessage && valuesMessage);
  assert.notEqual(listMessage.id, valuesMessage.id);

  main.emit('message', {
    type: 'secrets.result',
    id: valuesMessage.id,
    ok: true,
    result: { values: { GH_TOKEN: 'ghp_value' } },
  });
  main.emit('message', {
    type: 'secrets.result',
    id: listMessage.id,
    ok: true,
    result: { secrets: [] },
  });

  assert.deepEqual(await values, { values: { GH_TOKEN: 'ghp_value' } });
  assert.deepEqual(await list, { secrets: [] });
});
