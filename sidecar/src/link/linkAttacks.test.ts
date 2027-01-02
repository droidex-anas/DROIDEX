// What a hacked PC, here linux, must never manage against the other PCs of its user.
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { EventEmitter, once } from 'node:events';
import { after, before, test, type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { Invitation, LinkHello, PagePc, PcKind } from '@droidex/protocol/wire';
import {
  encodeBase64,
  fingerprint,
  randomNonce,
  signIdentity,
} from '../../../packages/remote/src/index.js';
import { claimHandle } from '../remote/relayConnection.js';
import { Cpace } from './cpace.js';
import { dialPc, IncomingLinks, openPipe, Unreachable } from './dialPc.js';
import { addressKey, readCode, showCodes, type OtherPc } from './linkCode.js';
import { LinkStore, type LinkStorage } from './linkStore.js';
import { MyPcs } from './myPcs.js';
import { PipeClosed, type PcLink } from './pcLink.js';

// The second one is in the hands of an attacker.
const relays = [1, 2].map(() =>
  fork(fileURLToPath(new URL('./dev/localRelay.ts', import.meta.url)), {
    execArgv: ['--import', 'tsx'],
  }),
);
let [relayUrl, evilUrl] = ['', ''];
before(async () => {
  [relayUrl = '', evilUrl = ''] = await Promise.all(
    relays.map(async (relay) => {
      const [{ port }] = (await once(relay, 'message')) as [{ port: number }];
      return `ws://127.0.0.1:${String(port)}`;
    }),
  );
});
after(() => {
  for (const relay of relays) relay.kill();
});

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
async function open(
  t: TestContext,
  name: string,
  storage = memory(),
  url = relayUrl,
): Promise<MyPcs> {
  const pcs = await MyPcs.open({ relayUrl: url, name }, storage);
  t.after(() => {
    pcs.stop();
  });
  return pcs;
}
type Join = () => Promise<OtherPc>;
/** Shows codes on a PC. `code` waits for the first, second or later one. */
function showCode(pcs: MyPcs, kind: PcKind = 'computer', whileJoining = (join: Join) => join()) {
  const codes: string[] = [];
  const shown = new EventEmitter();
  const joined = pcs.showCode({
    kind,
    onShow: (showing) => {
      if (!showing?.code) shown.emit('none');
      if (!showing?.code || codes.includes(showing.code)) return;
      codes.push(showing.code);
      shown.emit('code');
    },
    whileJoining,
  });
  const code = async (index: number) => {
    while (codes.length <= index) await once(shown, 'code');
    return codes[index] ?? '';
  };
  return { joined, code, codes, shown };
}
/** The user types the code of a PC on `by`, and says yes. The others know it when this returns. */
async function link(by: MyPcs, pcs: MyPcs, kind?: PcKind): Promise<string> {
  const { joined, code } = showCode(pcs, kind);
  await by.find(await code(0));
  const { id } = await by.add();
  await joined;
  return id;
}
async function add(t: TestContext, by: MyPcs, name: string, kind?: PcKind) {
  const storage = memory();
  const pcs = await open(t, name, storage);
  return { pcs, storage, id: await link(by, pcs, kind) };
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

/** What the other PC refuses `who` with. Dials until it is on the relay. */
async function refusal(who: LinkStore, id: string): Promise<string> {
  for (;;)
    try {
      await dialAs(who, id);
      return 'let in';
    } catch (error) {
      if (!(error instanceof Unreachable)) return String(error);
    }
}

/** Stands at the address of a code, as the relay could. `talk` is what it does with a caller. */
async function standAt(t: TestContext, code: string, talk: (pipe: PcLink) => Promise<void>) {
  const { address } = readCode(code);
  const identity = await addressKey(address);
  await claimHandle(evilUrl, address, identity);
  const place = new IncomingLinks({
    relayUrl: evilUrl,
    address,
    identity,
    signal: t.signal,
    prove: talk,
    admit: () => Promise.resolve(),
  });
  t.after(() => {
    place.relay.stop();
  });
  await place.goOnline();
}
/** Calls the PC that shows a code, as anyone could who knows its first half. */
async function callAt(code: string): Promise<PcLink> {
  const { address } = readCode(code);
  const pin = await fingerprint((await addressKey(address)).publicKey);
  const { pipe } = await openPipe({ relayUrl, address, pin, name: 'it', nobodyThere: 'Nobody' });
  return pipe;
}

test('a guess uses the code up and links nothing', { timeout: 10_000 }, async (t) => {
  const [mac, linux] = [await open(t, 'mac'), await open(t, 'linux')];
  const { code, codes, shown } = showCode(linux);
  const first = await code(0);
  const wrong = first.slice(0, 8) + (first.endsWith('2') ? '3' : '2');
  await assert.rejects(mac.find(wrong), /not right/);
  await assert.rejects(mac.find(first), /No PC shows this code/);

  const second = await code(1);
  (await callAt(second)).close();
  const [caller, late] = [await callAt(second), await callAt(second)];
  const inputs = { password: '', channelId: '', sessionId: '', initiator: '', responder: '' };
  const share = encodeBase64(new Cpace('initiator', inputs).share);
  caller.send({ share });
  assert.deepEqual(Object.keys(Object(await caller.next())), ['share']);
  late.send({ share });
  await assert.rejects(late.next(), PipeClosed, 'a code is good for one guess, not one for each');
  // Who hangs up after the share has guessed too, and who only called has not.
  const isOver = once(shown, 'none');
  caller.close();
  await isOver;
  const vm = showCode(await open(t, 'vm'));
  await mac.find(await vm.code(0));
  mac.dropFound();
  await vm.code(1);
  assert.equal(codes.length, 2, 'linux waits after a second guess, and vm not after a no');
  assert.deepEqual([mac.list.pcs, linux.list.pcs], [[], []]);
});

test(
  'a relay that stands between both PCs learns nothing and links nothing',
  { timeout: 10_000 },
  async (t) => {
    const mac = await open(t, 'mac', memory(), evilUrl);
    const linux = await open(t, 'linux');
    const { code } = showCode(linux);
    const heard: unknown[] = [];
    const hear = async (pipe: PcLink) => {
      const message = await pipe.next();
      heard.push(message);
      return message;
    };

    const first = await code(0);
    await standAt(t, first, async (pipe) => {
      const other = await callAt(first);
      for (;;) {
        other.send(await hear(pipe));
        pipe.send(await hear(other));
      }
    });
    await assert.rejects(mac.find(first), /not right/);

    const second = await code(1);
    await standAt(t, second, async (pipe) => {
      pipe.send(await hear(pipe));
      pipe.send({ ...Object(await hear(pipe)), name: 'linux', kind: 'computer' });
      await hear(pipe);
    });
    await assert.rejects(mac.find(second), /not right/, 'its own proof sent back');

    const keys = heard.map((message) => Object.keys(Object(message)).join());
    assert.deepEqual(keys, ['share', 'share', 'proof', 'share', 'proof'], 'and no name');
    assert.deepEqual([mac.list.pcs, linux.list.pcs], [[], []]);
  },
);

test('nobody gets in or stays in without the user’s consent', async (t) => {
  const mac = await open(t, 'mac');
  const vm = await add(t, mac, 'vm', 'worker');
  const [linux, stranger] = [await LinkStore.open(memory()), await LinkStore.open(memory())];
  const invited = new Promise<Invitation>((resolve) => {
    void showCodes({
      relayUrl,
      name: 'linux',
      kind: 'computer',
      signal: t.signal,
      onShow: ({ code, by }) => {
        if (!code || by) return;
        void mac.find(code).then(() => {
          assert.equal(mac.list.pcs.length, 1, 'linux has to wait until the user says yes');
          return mac.add();
        });
      },
      join: async (invitation) => {
        await dialAs(linux, invitation.id, { join: invitation.secret });
        resolve(invitation);
        return { name: 'mac', kind: 'computer' };
      },
    });
  });
  const { id: macId, secret } = await invited;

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
    const macId = vm.pcs.list.parent?.id ?? '';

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
  await open(t, 'third', off.storage);
  assert.match(await refusal(await LinkStore.open(linux.storage), off.id), /not on the list/);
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
  const { id } = (await LinkStore.open(keys)).identity;
  assert.match(await refusal(await LinkStore.open(memory()), id), /not on the list/);
  const vm = await open(t, 'vm', off.storage);
  await until(vm, () => vm.isRemoved);
});

test('linux does not keep its control when the user adds it again as a worker', async (t) => {
  const mac = await open(t, 'mac');
  const linux = await add(t, mac, 'linux');
  await linux.pcs.remove(linux.pcs.list.parent?.id ?? '');
  // A PC whose line drops before it hears the no asks again.
  const { code } = showCode(linux.pcs, 'worker', (join) => join().catch(join));
  await mac.find(await code(0));
  await assert.rejects(mac.add(), /already linked as a computer/);
  assert.equal(linux.pcs.list.parent, null, 'it joined as a worker, and controls mac');
});

test('a PC that was let in counts as added, whatever ends its code', async (t) => {
  const storage = memory();
  const [mac, linux] = [await open(t, 'mac', storage), await open(t, 'linux')];
  const other = showCode(await open(t, 'vm'));
  const { code, joined } = showCode(linux);
  await mac.find(await code(0));
  const { saveList } = storage;
  storage.saveList = async (text) => {
    if (text.includes('linux')) {
      linux.hideCode();
      await mac.find(await other.code(0));
    }
    await saveList(text);
  };
  const adding = mac.add();
  mac.dropFound();
  assert.equal((await adding).name, 'linux');
  assert.equal((await joined)?.name, 'mac');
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
    await link(linux.pcs, b.pcs);
    await until(b.pcs, () => b.pcs.list.mayControl(macId));
    firstMac.stop();
    const mac = await open(t, 'mac', macKeys);
    await assert.rejects(mac.call(b.id, 'list.refresh', null), /Only a directly linked PC/);
    assert.equal(mac.hasLink(b.id), true, 'refusing list.refresh must not close the open line');
    await mac.call(b.id, 'ping', null);
  },
);
