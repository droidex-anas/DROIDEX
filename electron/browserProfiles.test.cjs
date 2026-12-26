const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { createBrowserProfiles } = require('./browserProfiles.cjs');

const BASE = 'persist:droidex-browser';

function profilesIn(t) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'browser-profiles-'));
  t.after(() => fs.rmSync(folder, { recursive: true }));
  const filePath = path.join(folder, 'profiles.json');
  return {
    filePath,
    open: () => createBrowserProfiles({ filePath: () => filePath, basePartition: BASE }),
  };
}

test('a page keeps its profile, and the sign-ins from before profiles stay', (t) => {
  const { open } = profilesIn(t);
  const profiles = open();
  assert.equal(profiles.partitionOfPage('old-chat'), BASE);

  const work = profiles.create({ name: 'Work' });
  profiles.use({ browserSessionId: 'work-chat', id: work.id });
  const workPartition = profiles.partitionOfPage('work-chat');
  assert.notEqual(workPartition, BASE);
  assert.equal(profiles.partitionOfPage('new-chat'), workPartition);

  const reopened = open();
  assert.equal(reopened.partitionOfPage('old-chat'), BASE);
  assert.equal(reopened.partitionOfPage('work-chat'), workPartition);
});

test('deleting a profile puts its pages on the first one, which cannot be deleted', (t) => {
  const profiles = profilesIn(t).open();
  const work = profiles.create({ name: 'Work' });
  profiles.use({ browserSessionId: 'chat', id: work.id });

  assert.deepEqual(profiles.remove({ id: work.id }), ['chat']);
  assert.equal(profiles.partitionOfPage('chat'), BASE);
  assert.throws(() => profiles.partitionOf(work.id));
  assert.throws(() => profiles.remove({ id: profiles.list().firstId }));
});

test('a page from before profiles stays on the first one', (t) => {
  const profiles = profilesIn(t).open();
  const work = profiles.create({ name: 'Work' });
  profiles.use({ browserSessionId: 'work-chat', id: work.id });

  profiles.keepPages({ pages: ['old-chat', 'work-chat'] });
  assert.equal(profiles.partitionOfPage('old-chat'), BASE);
  assert.notEqual(profiles.partitionOfPage('work-chat'), BASE);
});

test('an unreadable file is kept when a page opens', (t) => {
  t.mock.method(console, 'error', () => {});
  const { filePath, open } = profilesIn(t);
  fs.writeFileSync(filePath, '{');
  assert.equal(open().partitionOfPage('chat'), BASE);
  assert.equal(fs.readFileSync(`${filePath}.unreadable`, 'utf8'), '{');
});
