import assert from 'node:assert/strict';
import { test } from 'node:test';
import { RunError } from '../runs/git.js';
import { LinkHost } from './linkHost.js';

test('a PC without links never touches the keychain, and one whose key is lost can start over', async () => {
  const asked: string[] = [];
  let list: string | null = null;
  const host = new LinkHost({
    name: 'mac',
    relayUrl: 'ws://127.0.0.1:1',
    keys: {
      loadKey: () => {
        asked.push('load');
        return Promise.reject(new Error('The key could not be read.'));
      },
      saveKey: () => Promise.reject(new Error('The key could not be saved.')),
      deleteKey: () => Promise.resolve(void asked.push('delete')),
    },
    file: {
      loadList: () => Promise.resolve(list),
      saveList: () => Promise.resolve(),
      deleteList: () => Promise.resolve(void (list = null)),
    },
    onChange: () => undefined,
    user: {
      follow: () => Promise.resolve(),
      sync: () => Promise.reject(new Error('No other computer is linked.')),
      onChange: () => undefined,
    },
  });

  await host.start();
  assert.equal((await host.handle({ type: 'state' })).problem, null);
  assert.deepEqual(asked, []);

  list = JSON.stringify({ claimed: true, parent: null, children: [] });
  await host.start();
  assert.match((await host.handle({ type: 'state' })).problem ?? '', /could not be read/);
  // A run may still go on over there, so this is not its final no.
  await assert.rejects(host.call('pc', 'run.follow', {}), (error) => !(error instanceof RunError));
  await host.handle({ type: 'leave' });
  assert.equal(asked.at(-1), 'delete');
  assert.equal((await host.handle({ type: 'state' })).problem, null);
  host.stop();
});
