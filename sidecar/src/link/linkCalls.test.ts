import assert from 'node:assert/strict';
import { test } from 'node:test';
import { pcKeySchema } from '@droidex/protocol/wire';
import { createIdentity, fingerprint } from '../../../packages/remote/src/index.js';
import { REMOTE_DESKTOP_METHODS } from '../../../packages/remote/src/application.js';
import type { RunHandlers } from '../runs/runLink.js';
import { CallDesk, LINK_CALLS } from './linkCalls.js';
import { LinkStore } from './linkStore.js';
import { PcList } from './pcList.js';

const USER = { userId: null, idRound: 0, isCounting: true, switchRound: 0 };
const INPUTS: Record<keyof typeof LINK_CALLS, unknown> = {
  ping: null,
  'list.sync': { added: [], removed: [] },
  'user.sync': USER,
  'run.probe': {},
  'run.chunk': {},
  'run.start': {},
  'run.follow': {},
  'run.stop': {},
};
const answer = () => Promise.resolve(null);
const RUNS: RunHandlers = {
  'run.probe': answer,
  'run.chunk': answer,
  'run.start': answer,
  'run.follow': answer,
  'run.stop': answer,
};

async function addPc(list: PcList, name: string, kind: 'computer' | 'worker') {
  const { publicKey } = await createIdentity();
  await list.add({ key: pcKeySchema.parse(publicKey), name, kind });
  return fingerprint(publicKey);
}

test('only a listed computer may use a call, and nothing outside the table exists', async () => {
  const store = await LinkStore.open({
    loadKey: async () => null,
    saveKey: async () => undefined,
    loadList: async () => null,
    saveList: async () => undefined,
  });
  const list = new PcList(store);
  const user = { sync: async () => USER };
  const stopped = new AbortController().signal;
  const desk = new CallDesk({ list, runs: RUNS, user, stopped }, 'mac');
  const computer = await addPc(list, 'linux', 'computer');
  const worker = await addPc(list, 'vm', 'worker');
  const removed = await addPc(list, 'old', 'computer');
  await list.remove(removed);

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
    assert.equal(await ask(computer, method, input), true, `a computer may use ${method}`);
    assert.equal(await ask(worker, method, input), false, `a worker may not use ${method}`);
    assert.equal(await ask(removed, method, input), false, `a removed PC may not use ${method}`);
  }
  await list.setMayControl(computer, false);
  const allowed = [];
  for (const [method, input] of Object.entries(INPUTS))
    if (await ask(computer, method, input)) allowed.push(method);
  // It may still see to what was accepted before, but start nothing new.
  assert.deepEqual(allowed, ['list.sync', 'user.sync', 'run.follow', 'run.stop']);
  for (const method of [...REMOTE_DESKTOP_METHODS, 'constructor', '__proto__'])
    for (const from of [computer, worker, removed])
      assert.equal(await ask(from, method, null), false, `${method} is not a call between PCs`);
});
