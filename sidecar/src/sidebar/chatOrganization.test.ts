import assert from 'node:assert/strict';
import { mkdtemp, readdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import type { ServerEvent } from '@droidex/protocol';
import { ChatOrganizationStore } from './chatOrganization.js';

test("a window's older organization is taken in once, and the sidecar's own fields win", async () => {
  const file = join(await mkdtemp(join(tmpdir(), 'chat-organization-')), 'chat-organization.json');
  const events: ServerEvent[] = [];
  const store = new ChatOrganizationStore((event) => events.push(event), file);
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
  assert.deepEqual(new ChatOrganizationStore(() => undefined, file).event(), expected);
});

test('an unreadable file is set aside, so the window can refill it', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'chat-organization-'));
  const file = join(dir, 'chat-organization.json');
  await writeFile(file, '{not json');
  const store = new ChatOrganizationStore(() => undefined, file);
  assert.deepEqual(store.event().imported, false);
  assert.equal((await readdir(dir)).filter((name) => name.includes('.unreadable-')).length, 1);
});
