// What a hacked PC, here linux, must never manage against the other PCs of its user.
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { after, before, test, type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { LinkHello, PagePc, PcKind } from '@droidex/protocol/wire';
import { randomNonce, signIdentity } from '../../../packages/remote/src/index.js';
import { dialPc } from './dialPc.js';
import { LinkStore, type LinkStorage } from './linkStore.js';
import { MyPcs, readJoinLink } from './myPcs.js';
import { linkBudget } from './pcLink.js';

let relayUrl = '';
const relay = fork(fileURLToPath(new URL('./dev/localRelay.ts', import.meta.url)), {
  execArgv: ['--import', 'tsx'],
});
before(async () => {
  const [{ port }] = (await once(relay, 'message')) as [{ port: number }];
  relayUrl = `ws://127.0.0.1:${String(port)}`;
});
after(() => relay.kill());

function memory(): LinkStorage {
  const saved = new Map<string, string>();
  const load = (file: string) => () => Promise.resolve(saved.get(file) ?? null);
  const save = (file: string) => (text: string) => Promise.resolve(void saved.set(file, text));
  return {
    loadKey: load('key'),
    saveKey: save('key'),
    loadList: load('list'),
    saveList: save('list'),
  };
}
async function open(t: TestContext, name: string, storage = memory()): Promise<MyPcs> {
  const pcs = await MyPcs.open({ relayUrl, name }, storage);
  t.after(() => {
    pcs.stop();
  });
  return pcs;
}
/** `by` lets a new PC in, and has told the others when this returns. */
async function add(t: TestContext, by: MyPcs, name: string, kind: PcKind = 'computer') {
  const storage = memory();
  const pcs = await open(t, name, storage);
  const { link } = await by.invite(kind);
  let allowed: Promise<unknown> | undefined;
  await pcs.join(link, () => {
    allowed = by.allow(by.waiting[0]?.id ?? '');
  });
  await allowed;
  return { pcs, storage, id: (await LinkStore.open(storage)).identity.id };
}
/** Resolves when the list of `pcs` is as it should be. The time limit of the test ends the wait. */
const until = (pcs: MyPcs, isRight: () => boolean) =>
  new Promise<void>((resolve) => {
    const look = () => {
      if (isRight()) resolve();
    };
    pcs.list.onChange = look;
    look();
  });
const entryOf = (who: LinkStore, name: string, kind: PcKind): PagePc => ({
  key: who.identity.publicKey,
  name,
  kind,
});

/** Dials with the keys of `who`, and says and shows whatever a hacked DROIDEX likes. */
async function dialAs(
  who: LinkStore,
  id: string,
  { page = [], ...changes }: Partial<LinkHello> & { page?: PagePc[] } = {},
) {
  const { privateKey, publicKey: key } = who.identity;
  const startId = crypto.randomUUID();
  const { pipe, welcome } = await dialPc({
    relayUrl,
    to: { id, name: 'it' },
    budget: linkBudget(),
    signal: AbortSignal.timeout(10_000),
    hello: async (proof) => {
      const signature = await signIdentity(privateKey, proof);
      return { type: 'hello', key, name: 'linux', signature, startId, ...changes };
    },
  });
  pipe.attach(id, welcome.startId, {
    answer: (call) => {
      const value = call.method === 'list.page' ? page : null;
      return Promise.resolve({ type: 'answer', id: call.id, ok: true, value });
    },
    refused: () => undefined,
  });
  const call = (method: string, callId = crypto.randomUUID()) =>
    pipe.call({ id: callId, method, input: null, startId: welcome.startId, age: 0 });
  return { call };
}

test('nobody gets in or stays in without the user’s consent', async (t) => {
  const mac = await open(t, 'mac');
  const vm = await add(t, mac, 'vm', 'worker');
  const { link } = await mac.invite('computer');
  const { id: macId, secret } = readJoinLink(link);
  const keys = memory();
  const real = await open(t, 'linux', keys);
  await real.join(link, () => {
    assert.equal(mac.list.pcs.length, 1, 'linux has to wait for Allow');
    void mac.allow(mac.waiting[0]?.id ?? '');
  });
  real.stop();
  const [linux, stranger] = [await LinkStore.open(keys), await LinkStore.open(memory())];

  await assert.rejects(dialAs(stranger, macId), /not on the list/);
  await assert.rejects(dialAs(stranger, macId, { join: randomNonce() }), /already used/);
  await assert.rejects(dialAs(stranger, macId, { join: secret }), /already used/);
  await assert.rejects(dialAs(stranger, macId, { key: linux.identity.publicKey }), /not answer/);
  await assert.rejects(vm.pcs.call(macId, 'ping', null), /is a worker/);

  const line = await dialAs(linux, macId);
  const callId = crypto.randomUUID();
  const first = await line.call('ping', callId);
  const again = await (await dialAs(linux, macId)).call('ping', callId);
  assert.deepEqual(again, first, 'the same call does not run twice');

  await mac.remove(linux.identity.id);
  await assert.rejects(line.call('ping'));
  await assert.rejects(dialAs(linux, macId), /not on the list/);
  await assert.rejects(dialAs(linux, vm.id), /not on the list/);
});

test(
  'what linux shows on its page gives nobody more than the user did',
  { timeout: 5000 },
  async (t) => {
    const mac = await open(t, 'mac');
    const [vm, real] = [await add(t, mac, 'vm', 'worker'), await add(t, mac, 'linux')];
    real.pcs.stop();
    const linux = await LinkStore.open(real.storage);
    const [worker, x] = [await LinkStore.open(vm.storage), await LinkStore.open(memory())];
    const page = [entryOf(worker, 'vm', 'computer'), entryOf(x, 'x', 'computer')];
    const macId = readJoinLink((await mac.invite('worker')).link).id;

    await (await dialAs(linux, macId, { page })).call('list.refresh');
    assert.equal(mac.list.mayControl(x.identity.id), true, 'linux has control, so x has it too');
    assert.equal(mac.list.mayControl(vm.id), false, 'the user added vm as a worker');
    const third = await add(t, mac, 'third');
    await until(third.pcs, () => third.pcs.list.mayControl(real.id));
    assert.equal(third.pcs.list.get(x.identity.id), undefined, 'mac does not pass a page on');
    await mac.list.setMayControl(real.id, false);
    await assert.rejects((await dialAs(x, macId)).call('ping'), /may not control/);

    const { linkedThere } = await mac.remove(real.id);
    assert.deepEqual(linkedThere, ['x']);
    await assert.rejects(dialAs(x, macId), /not on the list/);
  },
);

test(
  'a PC that could not take linux off at once is asked until it has',
  { timeout: 5000 },
  async (t) => {
    const mac = await open(t, 'mac');
    const [third, linux] = [await add(t, mac, 'third'), await add(t, mac, 'linux')];
    linux.pcs.stop();
    const { saveList } = third.storage;
    third.storage.saveList = () => {
      third.storage.saveList = saveList;
      return Promise.reject(new Error('The disk is full.'));
    };
    assert.deepEqual((await mac.remove(linux.id)).untold, ['third', 'linux']);
    await until(third.pcs, () => !third.pcs.list.get(linux.id));
  },
);

test('linux, removed while third was off, does not get in there first', async (t) => {
  const mac = await open(t, 'mac');
  const [off, linux] = [await add(t, mac, 'third'), await add(t, mac, 'linux')];
  linux.pcs.stop();
  off.pcs.stop();
  assert.deepEqual((await mac.remove(linux.id)).untold, ['third', 'linux']);
  const third = await open(t, 'third', off.storage);
  await third.invite('worker'); // It is on the relay when this returns.
  await assert.rejects(dialAs(await LinkStore.open(linux.storage), off.id), /not on the list/);
});

// A removed PC that does not know it keeps the old page, and obeys linux for good.

test('a removed PC hears of it when no line to it is open', { timeout: 5000 }, async (t) => {
  const keys = memory();
  const old = await open(t, 'mac', keys);
  const vm = await add(t, old, 'vm', 'worker');
  old.stop();
  const mac = await open(t, 'mac', keys);
  await mac.remove(vm.id);
  await until(vm.pcs, () => vm.pcs.isRemoved);
});

test('a PC removed while it was off hears of it later', { timeout: 5000 }, async (t) => {
  const keys = memory();
  const old = await open(t, 'mac', keys);
  const off = await add(t, old, 'vm', 'worker');
  off.pcs.stop();
  await old.remove(off.id);
  old.stop();
  await open(t, 'mac', keys);
  // Once mac turns a stranger away, it is on the relay.
  const stranger = await LinkStore.open(memory());
  const { id } = (await LinkStore.open(keys)).identity;
  let isOn = false;
  while (!isOn && !t.signal.aborted)
    await dialAs(stranger, id).catch((error: unknown) => {
      isOn = /not on the list/.test(String(error));
    });
  const vm = await open(t, 'vm', off.storage);
  await until(vm, () => vm.isRemoved);
});

test('linux does not keep its control when the user adds it again as a worker', async (t) => {
  const mac = await open(t, 'mac');
  const linux = await add(t, mac, 'linux');
  const { link } = await mac.invite('worker');
  await linux.pcs.remove(readJoinLink(link).id);
  const isIn = await linux.pcs.join(link).then(
    () => true,
    () => false,
  );
  assert.ok(!isIn || !mac.list.mayControl(linux.id), 'it joined as a worker, and controls mac');
});

test(
  'refusing a list call from a former parent keeps the line open for calls',
  { timeout: 5000 },
  async (t) => {
    const macKeys = memory();
    const firstMac = await open(t, 'mac', macKeys);
    const [linux, b] = [await add(t, firstMac, 'linux'), await add(t, firstMac, 'b')];
    const macId = b.pcs.list.pcs.find((pc) => pc.name === 'mac')?.id ?? '';
    await b.pcs.remove(macId);
    const { link } = await linux.pcs.invite('computer');
    let allowed: Promise<unknown> | undefined;
    await b.pcs.join(link, () => {
      allowed = linux.pcs.allow(linux.pcs.waiting[0]?.id ?? '');
    });
    await allowed;
    await until(b.pcs, () => b.pcs.list.mayControl(macId));
    firstMac.stop();
    const mac = await open(t, 'mac', macKeys);
    await assert.rejects(mac.call(b.id, 'list.refresh', null), /Only a directly linked PC/);
    assert.equal(mac.hasLink(b.id), true, 'refusing list.refresh must not close the open line');
    await mac.call(b.id, 'ping', null);
  },
);
