import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import type { ServerEvent } from '@droidex/protocol';
import { ChatOrganizationStore } from './chatOrganization.js';

const noStarter = () => undefined;

test("a window's older organization is taken in once, and the sidecar's own fields win", async () => {
  const file = join(await mkdtemp(join(tmpdir(), 'chat-organization-')), 'chat-organization.json');
  const events: ServerEvent[] = [];
  const store = new ChatOrganizationStore((event) => events.push(event), noStarter, file);
  assert.deepEqual(store.event(), { type: 'chats.organization', chats: {}, imported: false });

  // A session tool archived a chat before any window connected.
  store.organize('kept', { kind: 'archive' }, 5);
  store.import({
    kept: { pinnedAt: 1, displayTitle: 'Old' },
    pinned: { pinnedAt: 2, displayTitle: 'Mine' },
  });
  store.import({ late: { pinnedAt: 3 } });
  const expected = {
    type: 'chats.organization',
    imported: true,
    chats: {
      kept: { displayTitle: 'Old', archivedAt: 5 },
      pinned: { pinnedAt: 2, displayTitle: 'Mine' },
    },
  };
  assert.deepEqual(store.event(), expected);
  assert.deepEqual(events.at(-1), expected);

  await store.flush();
  assert.deepEqual(new ChatOrganizationStore(() => undefined, noStarter, file).event(), expected);
});

test('an unreadable file is set aside, so the window can refill it', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'chat-organization-'));
  const file = join(dir, 'chat-organization.json');
  await writeFile(file, '{not json');
  const store = new ChatOrganizationStore(() => undefined, noStarter, file);
  assert.deepEqual(store.event().imported, false);
  assert.equal((await readdir(dir)).filter((name) => name.includes('.unreadable-')).length, 1);
});

test('nesting survives a restart outside what an older app reads, and a loop is refused', async () => {
  const file = join(await mkdtemp(join(tmpdir(), 'chat-organization-')), 'chat-organization.json');
  const starterOf = (id: string) => (id === 'started' ? 'lead' : undefined);
  const store = new ChatOrganizationStore(() => undefined, starterOf, file);
  store.organize('chat', { kind: 'rename', title: 'Mine' });
  assert.equal(store.organize('chat', { kind: 'nest', under: 'started' }), true);
  for (const under of ['lead', 'started', 'chat'])
    assert.equal(store.organize('lead', { kind: 'nest', under }), false);
  // Under another chat, it would still fall back to its starter once that one is archived.
  store.organize('started', { kind: 'nest', under: 'other' });
  assert.equal(store.organize('lead', { kind: 'nest', under: 'started' }), false);
  assert.equal(store.organize('started', { kind: 'nest', under: null }), true);
  assert.equal(store.organize('lead', { kind: 'nest', under: 'started' }), true);
  await store.flush();

  const saved = JSON.parse(await readFile(file, 'utf8')) as { chats: unknown };
  assert.deepEqual(saved.chats, { chat: { displayTitle: 'Mine' }, started: {}, lead: {} });
  const { chats } = new ChatOrganizationStore(() => undefined, starterOf, file).event();
  assert.deepEqual(chats, {
    chat: { displayTitle: 'Mine', nestedUnder: 'started' },
    started: { nestedUnder: null },
    lead: { nestedUnder: 'started' },
  });
});
