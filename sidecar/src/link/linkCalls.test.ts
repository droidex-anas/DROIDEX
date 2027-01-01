import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { REMOTE_DESKTOP_METHODS } from '../../../packages/remote/src/application.js';
import { CallDispatcher, LINK_CALLS, type LinkCallDef } from './linkCalls.js';
import { PcList } from './pcList.js';

function memoryStorage() {
  let saved: string | null = null;
  return {
    load: async () => saved,
    save: async (data: string) => {
      saved = data;
    },
  };
}

describe('LINK_CALLS table', () => {
  it('refuses a worker and a removed PC on every call, refuses REMOTE_DESKTOP_METHODS, enforces mayControl, and never runs a call id twice', async () => {
    const mac = await PcList.create({ name: 'Mac', kind: 'computer', ...memoryStorage() });
    const linux = await PcList.create({ name: 'Linux', kind: 'computer', ...memoryStorage() });
    const vm = await PcList.create({ name: 'VM', kind: 'worker', ...memoryStorage() });

    await mac.addPc(linux.me);
    await mac.addPc(vm.me);

    const dispatcher = new CallDispatcher(mac);
    const noopProgress = () => undefined;

    // Active computer may call ping and list.sync.
    const pong = await dispatcher.dispatch(linux.me.id, 'call-ping-1', 'ping', {}, noopProgress);
    assert.equal((pong as { pong: boolean }).pong, true);

    const synced = await dispatcher.dispatch(
      linux.me.id,
      'call-sync-1',
      'list.sync',
      { list: linux.exportListFor('computer') },
      noopProgress,
    );
    assert.ok(Array.isArray((synced as { list: { adds: unknown[] } }).list.adds));

    // A worker is refused every call in LINK_CALLS and every unknown method.
    let seq = 0;
    for (const method of [...Object.keys(LINK_CALLS), 'run.start', 'unknown.method']) {
      await assert.rejects(
        dispatcher.dispatch(vm.me.id, `worker-call-${++seq}`, method, {}, noopProgress),
        /not allowed|not available|may not|refused/i,
      );
    }

    // No REMOTE_DESKTOP_METHODS are allowed over a link, even from a trusted computer.
    for (const method of REMOTE_DESKTOP_METHODS) {
      await assert.rejects(
        dispatcher.dispatch(linux.me.id, `remote-call-${++seq}`, method, {}, noopProgress),
        /not available|refused|may not/i,
      );
    }

    // Turning mayControl off refuses new control calls (ping) while keeping list.sync working.
    await mac.setMayControl(linux.me.id, false);
    await assert.rejects(
      dispatcher.dispatch(linux.me.id, 'call-ping-off-1', 'ping', {}, noopProgress),
      /control.*off|not allowed/i,
    );
    await dispatcher.dispatch(
      linux.me.id,
      'call-sync-off-1',
      'list.sync',
      { list: linux.exportListFor('computer') },
      noopProgress,
    );
    await mac.setMayControl(linux.me.id, true);

    // Same call id never runs twice, even across separate calls.
    let runs = 0;
    const customCalls: Record<string, LinkCallDef> = {
      ...LINK_CALLS,
      'test.once': {
        from: ['computer'],
        requiresControl: true,
        parse: (input) => input,
        run: async () => ({ count: ++runs }),
      },
    };
    const onceDispatcher = new CallDispatcher(mac, customCalls);
    const first = await onceDispatcher.dispatch(
      linux.me.id,
      'same-call-id-01',
      'test.once',
      {},
      noopProgress,
    );
    const second = await onceDispatcher.dispatch(
      linux.me.id,
      'same-call-id-01',
      'test.once',
      {},
      noopProgress,
    );
    assert.deepEqual(first, { count: 1 });
    assert.deepEqual(second, { count: 1 });
    assert.equal(runs, 1);

    // Removing a computer refuses every call in LINK_CALLS immediately.
    await mac.removePc(linux.me.id);
    for (const method of Object.keys(LINK_CALLS)) {
      await assert.rejects(
        dispatcher.dispatch(linux.me.id, `removed-call-${++seq}`, method, {}, noopProgress),
        /removed|not on|refused/i,
      );
    }
  });
});
