import assert from 'node:assert/strict';
import { test } from 'node:test';
import { pcKeySchema } from '@droidex/protocol/wire';
import { createIdentity, fingerprint } from '../../../packages/remote/src/index.js';
import { REMOTE_DESKTOP_METHODS } from '../../../packages/remote/src/application.js';
import { CallDesk, LINK_CALLS } from './linkCalls.js';
import { LinkStore } from './linkStore.js';
import { PcList } from './pcList.js';

const INPUTS: Record<keyof typeof LINK_CALLS, unknown> = {
  ping: null,
  'list.page': null,
  'list.refresh': null,
};

async function makeKey() {
  const { publicKey } = await createIdentity();
  const key = pcKeySchema.parse(publicKey);
  return { key, id: await fingerprint(key) };
}

test('call permissions match own entries, pages, kinds, and nothing outside the table exists', async () => {
  const store = await LinkStore.open({
    loadKey: async () => null,
    saveKey: async () => undefined,
    loadList: async () => null,
    saveList: async () => undefined,
  });
  const list = new PcList(store);
  const desk = new CallDesk(list, 'mac');
  const ownComputer = await makeKey();
  const worker = await makeKey();
  const removed = await makeKey();
  const fromPage = await makeKey();

  await list.add({ key: ownComputer.key, name: 'linux', kind: 'computer' });
  await list.add({ key: worker.key, name: 'vm', kind: 'worker' });
  await list.add({ key: removed.key, name: 'old', kind: 'computer' });
  await list.remove(removed.id);
  await list.savePage(
    ownComputer.id,
    [{ key: fromPage.key, name: 'desk', kind: 'computer' }],
    () => true,
  );

  const ask = async (from: string, method: string, input: unknown) => {
    const answer = await desk.answer(from, {
      type: 'call',
      id: crypto.randomUUID(),
      method,
      input,
      startId: desk.startId,
      age: 0,
    });
    return answer.ok;
  };

  for (const [method, input] of Object.entries(INPUTS)) {
    assert.equal(await ask(ownComputer.id, method, input), true, `own computer may use ${method}`);
    assert.equal(
      await ask(worker.id, method, input),
      method === 'list.page',
      `worker may only ask for the page (${method})`,
    );
    assert.equal(
      await ask(fromPage.id, method, input),
      method === 'ping',
      `page-only computer may use ping but not list calls (${method})`,
    );
    assert.equal(await ask(removed.id, method, input), false, `removed PC may not use ${method}`);
  }
  for (const method of [...REMOTE_DESKTOP_METHODS, 'constructor', '__proto__'])
    for (const from of [ownComputer.id, worker.id, fromPage.id, removed.id])
      assert.equal(await ask(from, method, null), false, `${method} is not a call between PCs`);
});
