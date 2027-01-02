import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { it } from 'node:test';
import { newTeammate } from '@droidex/protocol';
import { TeammateStore } from './TeammateStore.js';

it("merges a peer's teammates and leaves out those that could not be saved here", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'droidex-teammates-'));
  t.after(() => {
    rmSync(dir, { recursive: true, force: true });
  });
  const file = join(dir, 'teammates.json');
  const store = new TeammateStore(file);
  const qa = { ...newTeammate(), id: 'qa', name: 'QA' };
  const ops = { ...newTeammate(), id: 'ops', name: 'Ops' };
  await store.save(qa);

  const added = await store.mergeFromPeer([ops]);
  assert.equal(added.changed, true);
  assert.deepEqual(
    added.merged.map(({ id }) => id),
    ['qa', 'ops'],
  );
  assert.equal((await store.mergeFromPeer(store.list())).changed, false);

  const edited = await store.mergeFromPeer([{ ...qa, about: 'Tests every release.' }]);
  assert.equal(edited.changed, true);

  const refused = await store.mergeFromPeer([
    { ...ops, id: 'other', name: 'qa' },
    { ...ops, name: 'QA' },
    { ...ops, name: 'Bot' },
    { ...ops, id: 'unnamed', name: '' },
  ]);
  assert.equal(refused.changed, false);

  const reopened = new TeammateStore(file).list();
  assert.deepEqual(reopened, edited.merged);
  assert.equal(reopened[0]?.about, 'Tests every release.');
  assert.equal(reopened[1]?.name, 'Ops');
});
