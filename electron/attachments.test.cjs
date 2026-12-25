const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const fsp = require('node:fs/promises');
const attachments = require('./attachments.cjs');
const { liveCount } = require('./attachmentLiveRefs.cjs');

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'attachments-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return path.join(dir, 'store');
}

function pngDataUrl(text) {
  return `data:image/png;base64,${Buffer.from(text).toString('base64')}`;
}

function sha(text) {
  return crypto.createHash('sha256').update(text).digest('hex');
}

function manifest(store) {
  return JSON.parse(fs.readFileSync(path.join(store, 'attachments.json'), 'utf8'));
}

function writeManifest(store, value) {
  fs.mkdirSync(store, { recursive: true });
  fs.writeFileSync(path.join(store, 'attachments.json'), JSON.stringify(value));
}

function writeObject(store, text, ext = 'png') {
  const objects = path.join(store, 'objects');
  fs.mkdirSync(objects, { recursive: true });
  const target = path.join(objects, `${sha(text)}.${ext}`);
  fs.writeFileSync(target, text);
  return target;
}

function writeSizedObject(store, text, size, ext = 'png') {
  const target = writeObject(store, text, ext);
  fs.truncateSync(target, size);
  return target;
}

function entry(overrides = {}) {
  return {
    state: 'draft',
    refs: 1,
    pins: 0,
    mime: 'image/png',
    createdAt: Date.now(),
    lastReferencedAt: Date.now(),
    ...overrides,
  };
}

test('save writes content-addressed bytes once and duplicate drafts are reference counted', async (t) => {
  const store = tempDir(t);
  const first = await attachments.save(store, pngDataUrl('image-bytes'), 'owner');
  const duplicate = await attachments.save(store, pngDataUrl('image-bytes'), 'owner');
  assert.equal(first, duplicate);
  assert.equal(path.basename(first), `${sha('image-bytes')}.png`);
  assert.equal(path.dirname(first), path.join(store, 'objects'));
  assert.equal(fs.readFileSync(first, 'utf8'), 'image-bytes');
  assert.equal(fs.statSync(first).mode & 0o777 & 0o077, 0);

  await attachments.discard(store, first, 'owner');
  assert.ok(fs.existsSync(first), 'one discarded reference leaves the duplicate draft');
  await attachments.discard(store, first, 'owner');
  assert.ok(!fs.existsSync(first), 'the last draft reference removes the object');
});

test('saveFile keeps safe metadata and rejects empty, malformed, and oversized payloads', async (t) => {
  const store = tempDir(t);
  const data = `data:application/pdf;base64,${Buffer.from('%PDF-test').toString('base64')}`;
  const saved = await attachments.saveFile(
    store,
    { name: '../Q4 plan.pdf', dataUrl: data },
    'owner',
  );
  assert.match(path.basename(saved), /^[0-9a-f]{64}\.pdf$/);
  assert.deepEqual(await attachments.attachmentMetadata(store, saved), {
    name: 'Q4 plan.pdf',
    mime: 'application/pdf',
  });

  const plainText = await attachments.saveFile(
    store,
    {
      name: 'page.html',
      dataUrl: `data:text/plain;base64,${Buffer.from('plain text').toString('base64')}`,
    },
    'owner',
  );
  assert.match(path.basename(plainText), /\.txt$/, 'the stored extension follows the MIME type');

  await assert.rejects(
    () => attachments.save(store, 'data:image/svg+xml;base64,PHN2Zy8+', 'owner'),
    /Unsupported image type/,
  );
  await assert.rejects(
    () => attachments.saveFile(store, { name: 'x', dataUrl: 'not a data url' }, 'owner'),
    /base64 data URL/,
  );
  await assert.rejects(
    () => attachments.saveFile(store, { name: 'x', dataUrl: 'data:text/plain;base64,' }, 'owner'),
    /empty/,
  );
  await assert.rejects(
    () =>
      attachments.saveFile(
        store,
        { name: 'x', dataUrl: `data:text/plain;base64,${'A'.repeat(56 * 1024 * 1024)}` },
        'owner',
      ),
    /size limit/,
    'the encoded size is rejected before decoding',
  );
  const oversized = Buffer.alloc(40 * 1024 * 1024 + 1, 65);
  await assert.rejects(
    () =>
      attachments.saveFile(
        store,
        { name: 'x', dataUrl: `data:text/plain;base64,${oversized.toString('base64')}` },
        'owner',
      ),
    /size limit/,
    'the decoded size is rejected after decoding',
  );
});

test('sanitizeAttachmentName strips traversal and caps unicode display metadata', () => {
  assert.equal(attachments.sanitizeAttachmentName('../../secrets.txt'), 'secrets.txt');
  assert.equal(attachments.sanitizeAttachmentName('..'), null);
  assert.equal(attachments.sanitizeAttachmentName('résumé final.pdf'), 'résumé final.pdf');
  assert.equal(
    attachments.sanitizeAttachmentName('re\u0301sume\u0301 final.pdf'),
    're\u0301sume\u0301 final.pdf',
  );
  assert.equal(
    attachments.sanitizeAttachmentName('\u0939\u093f\u0928\u094d\u0926\u0940.pdf'),
    '\u0939\u093f\u0928\u094d\u0926\u0940.pdf',
  );
  const long = attachments.sanitizeAttachmentName(`${'é'.repeat(120)}.txt`);
  assert.ok(long !== null);
  assert.ok(long.endsWith('.txt'));
  assert.ok(Buffer.byteLength(long, 'utf8') <= 200);
  assert.ok([...long].length <= 120);
});

test('commit pins sent history and release only removes an unsent prompt pin', async (t) => {
  const store = tempDir(t);
  const first = await attachments.save(store, pngDataUrl('sent-image'), 'owner');
  const shared = await attachments.save(store, pngDataUrl('shared-image'), 'owner');
  await attachments.commitAttachments(store, [first, shared], 'owner');
  await attachments.commitAttachments(store, [shared], 'owner');

  await attachments.discard(store, first, 'owner');
  assert.ok(fs.existsSync(first), 'discard does not delete committed history');
  await attachments.releaseAttachments(store, [first]);
  assert.ok(!fs.existsSync(first), 'releasing the only unsent pin collects the object');
  await attachments.releaseAttachments(store, [shared]);
  assert.ok(fs.existsSync(shared), 'another prompt pin still owns the shared object');
});

test('restore moves a queued pin back to a draft ref without leaking on discard or resend', async (t) => {
  const store = tempDir(t);
  const discarded = await attachments.save(store, pngDataUrl('edit-discard'), 'owner');
  const resent = await attachments.save(store, pngDataUrl('edit-resend'), 'owner');
  await attachments.commitAttachments(store, [discarded, resent], 'owner');

  await attachments.restoreAttachments(store, [discarded, resent], 'editor');
  const restored = manifest(store).objects;
  assert.deepEqual(
    [path.basename(discarded), path.basename(resent)].map((name) => [
      restored[name].state,
      restored[name].refs,
      restored[name].pins,
    ]),
    [
      ['draft', 1, 0],
      ['draft', 1, 0],
    ],
  );

  await attachments.discard(store, discarded, 'editor');
  assert.ok(!fs.existsSync(discarded), 'discarding the edit consumes its only reference');

  await attachments.commitAttachments(store, [resent], 'editor');
  const committed = manifest(store).objects[path.basename(resent)];
  assert.deepEqual([committed.state, committed.refs, committed.pins], ['sent', 0, 1]);
});

test('restore and commit inversion preserves shared and auto-sent pins byte-for-byte', async (t) => {
  const store = tempDir(t);
  const shared = await attachments.save(store, pngDataUrl('shared-queued'), 'first');
  await attachments.save(store, pngDataUrl('shared-queued'), 'second');
  await attachments.commitAttachments(store, [shared], 'first');
  await attachments.commitAttachments(store, [shared], 'second');

  await attachments.restoreAttachments(store, [shared], 'editor');
  await attachments.releaseAttachments(store, [shared]);
  await attachments.commitAttachments(store, [shared], 'editor');
  const sharedEntry = manifest(store).objects[path.basename(shared)];
  assert.deepEqual([sharedEntry.state, sharedEntry.refs, sharedEntry.pins], ['sent', 0, 1]);
  assert.ok(fs.existsSync(shared), "the surviving queue entry's pin still owns the bytes");

  const sent = await attachments.save(store, pngDataUrl('auto-sent'), 'owner');
  await attachments.commitAttachments(store, [sent], 'owner');
  await attachments.restoreAttachments(store, [sent], 'editor');
  await attachments.commitAttachments(store, [sent], 'editor');
  const sentEntry = manifest(store).objects[path.basename(sent)];
  assert.deepEqual([sentEntry.state, sentEntry.refs, sentEntry.pins], ['sent', 0, 1]);
  assert.ok(fs.existsSync(sent), 'an auto-sent transcript attachment keeps its pin and bytes');
});

test('an owner released while restore is in flight cannot leave a zombie live ref', async (t) => {
  const store = tempDir(t);
  const restored = await attachments.save(store, pngDataUrl('restore-owner-race'), 'owner');
  await attachments.commitAttachments(store, [restored], 'owner');
  const originalMkdir = fsp.mkdir;
  let openRestore;
  const restoreGate = new Promise((resolve) => {
    openRestore = resolve;
  });
  let gateRestore = true;
  fsp.mkdir = async (...args) => {
    if (gateRestore) {
      gateRestore = false;
      await restoreGate;
    }
    return originalMkdir(...args);
  };
  try {
    const restorePromise = attachments.restoreAttachments(store, [restored], 'owner');
    await attachments.releaseAttachmentOwner(store, 'owner');
    openRestore();
    await assert.rejects(restorePromise, /no longer active/);
  } finally {
    openRestore();
    fsp.mkdir = originalMkdir;
  }
  const entry = manifest(store).objects[path.basename(restored)];
  assert.deepEqual([entry.state, entry.refs, entry.pins], ['sent', 0, 1]);
  assert.equal(liveCount(store, path.basename(restored)), 0);
});

test('reconciliation never sweeps live draft references across composers', async (t) => {
  const store = tempDir(t);
  const draft = await attachments.save(store, pngDataUrl('active-draft'), 'tile-a');
  const file = path.join(store, 'attachments.json');
  const value = manifest(store);
  value.objects[path.basename(draft)].lastReferencedAt = Date.now() - 60 * 60 * 1000;
  fs.writeFileSync(file, JSON.stringify(value));

  const result = await attachments.reconcileDraftAttachments(store, [], {
    now: Date.now() + 60 * 60 * 1000,
  });
  assert.equal(result.deleted, 0);
  assert.ok(fs.existsSync(draft), 'another mounted composer cannot sweep this live draft');
  await attachments.releaseAttachmentOwner(store, 'tile-a');
  assert.ok(!fs.existsSync(draft), 'owner teardown releases the uncommitted draft');
});

test('a save in flight when its owner is released cannot leave a zombie live ref', async (t) => {
  const store = tempDir(t);
  const originalMkdir = fsp.mkdir;
  let openSave;
  const saveGate = new Promise((resolve) => {
    openSave = resolve;
  });
  let gateSave = true;
  fsp.mkdir = async (...args) => {
    if (gateSave) {
      gateSave = false;
      await saveGate;
    }
    return originalMkdir(...args);
  };
  try {
    const savePromise = attachments.save(store, pngDataUrl('late-owner-save'), 'owner');
    await attachments.releaseAttachmentOwner(store, 'owner');
    openSave();
    await assert.rejects(savePromise, /no longer active/);
  } finally {
    openSave();
    fsp.mkdir = originalMkdir;
  }
  assert.equal(liveCount(store, `${sha('late-owner-save')}.png`), 0);
});

test('reconciliation retains restored draft paths and collects only stale unretained entries', async (t) => {
  const store = tempDir(t);
  const retained = writeObject(store, 'retained');
  const young = writeObject(store, 'young');
  const old = writeObject(store, 'old');
  const now = Date.now();
  writeManifest(store, {
    version: 1,
    objects: {
      [path.basename(retained)]: entry({ lastReferencedAt: now - 60 * 60 * 1000 }),
      [path.basename(young)]: entry({ lastReferencedAt: now }),
      [path.basename(old)]: entry({ lastReferencedAt: now - 60 * 60 * 1000 }),
    },
  });

  await attachments.reconcileDraftAttachments(store, [retained], { now });
  assert.ok(fs.existsSync(retained), 'a restored draft path is retained regardless of age');
  assert.ok(fs.existsSync(young), 'a young uncommitted object stays inside its grace window');
  assert.ok(!fs.existsSync(old), 'an unretained stale draft is collected');
});

test('a missing manifest recovers hash-valid objects as sent instead of sweeping them', async (t) => {
  const store = tempDir(t);
  const sent = writeObject(store, 'committed-history');
  const future = Date.now() + 60 * 60 * 1000;
  const result = await attachments.reconcileDraftAttachments(store, [], { now: future });
  assert.equal(result.deleted, 0);
  assert.ok(fs.existsSync(sent));
  assert.equal(manifest(store).objects[path.basename(sent)].state, 'sent');
});

test('corrupt lifecycle state fails closed and never sweeps existing objects', async (t) => {
  const store = tempDir(t);
  const object = writeObject(store, 'history');
  fs.writeFileSync(path.join(store, 'attachments.json'), '{corrupt');
  await assert.rejects(
    () => attachments.reconcileDraftAttachments(store, [], { now: Date.now() + 60 * 60 * 1000 }),
    /could not be read/,
  );
  assert.ok(fs.existsSync(object));
});

test('reconciliation removes crash orphans but not files inside the grace window', async (t) => {
  const store = tempDir(t);
  await attachments.save(store, pngDataUrl('manifest initializer'), 'owner');
  const objects = path.join(store, 'objects');
  const orphan = path.join(objects, `${sha('orphan')}.png`);
  fs.writeFileSync(orphan, 'orphan');
  const statTime = new Date(Date.now() - 10 * 60 * 1000);
  fs.utimesSync(orphan, statTime, statTime);
  const freshOrphan = path.join(objects, `${sha('fresh-orphan')}.png`);
  fs.writeFileSync(freshOrphan, 'fresh-orphan');

  await attachments.reconcileDraftAttachments(store, []);
  assert.ok(!fs.existsSync(orphan));
  assert.ok(fs.existsSync(freshOrphan));
});

test('draft budget evicts oldest first and protects live and boot-retained drafts', async (t) => {
  const store = tempDir(t);
  const mib = 1024 * 1024;
  const live = await attachments.save(store, pngDataUrl('live-draft'), 'live-owner');
  fs.truncateSync(live, 150 * mib);
  const bootRetained = writeSizedObject(store, 'boot-retained-draft', 150 * mib);
  const oldest = writeSizedObject(store, 'oldest-evicted-draft', 100 * mib);
  const middle = writeSizedObject(store, 'middle-evicted-draft', 100 * mib);
  const newest = writeSizedObject(store, 'newest-surviving-draft', 200 * mib);
  const now = Date.now();
  writeManifest(store, {
    version: 1,
    objects: {
      [path.basename(live)]: entry({ lastReferencedAt: now - 5000 }),
      [path.basename(bootRetained)]: entry({ lastReferencedAt: now - 4000 }),
      [path.basename(oldest)]: entry({ lastReferencedAt: now - 3000 }),
      [path.basename(middle)]: entry({ lastReferencedAt: now - 2000 }),
      [path.basename(newest)]: entry({ lastReferencedAt: now - 1000 }),
    },
  });

  await attachments.reconcileDraftAttachments(store, [bootRetained], {
    now,
    sweepKnownDrafts: false,
  });
  await attachments.save(store, pngDataUrl('budget-trigger'), 'trigger-owner');

  assert.ok(fs.existsSync(live), 'a mounted composer reference survives budget eviction');
  assert.ok(fs.existsSync(bootRetained), 'a restored boot draft survives budget eviction');
  assert.ok(!fs.existsSync(oldest), 'the oldest unprotected draft is evicted first');
  assert.ok(!fs.existsSync(middle), 'eviction continues by age until the budget fits');
  assert.ok(fs.existsSync(newest), 'the newest unprotected draft survives once the budget fits');
  const objects = manifest(store).objects;
  assert.equal(objects[path.basename(oldest)], undefined);
  assert.equal(objects[path.basename(middle)], undefined);
  assert.ok(objects[path.basename(live)]);
  assert.ok(objects[path.basename(bootRetained)]);
  assert.ok(objects[path.basename(newest)]);
});

test('concurrent saves serialize into one valid manifest and a failed operation does not jam the store', async (t) => {
  const store = tempDir(t);
  await assert.rejects(() => attachments.save(store, 'bad payload', 'owner'));
  const saved = await Promise.all(
    Array.from({ length: 12 }, (_, index) =>
      attachments.save(store, pngDataUrl(`concurrent-${String(index)}`), 'owner'),
    ),
  );
  assert.equal(new Set(saved).size, 12);
  assert.equal(Object.keys(manifest(store).objects).length, 12);
  for (const target of saved) assert.ok(fs.existsSync(target));
});

test('commit and discard refuse paths outside the object store and missing discard is idempotent', async (t) => {
  const store = tempDir(t);
  await assert.rejects(
    () => attachments.commitAttachments(store, ['/tmp/user-file.png'], 'owner'),
    /outside/,
  );
  await assert.rejects(() => attachments.discard(store, '/tmp/user-file.png', 'owner'), /outside/);
  const missing = path.join(store, 'objects', `${sha('missing')}.png`);
  await attachments.discard(store, missing, 'owner');
  assert.ok(!fs.existsSync(missing));
});

test('the store refuses symlinked roots and linked object files', async (t) => {
  const parent = tempDir(t);
  fs.mkdirSync(parent, { recursive: true });
  const real = path.join(parent, 'real');
  const link = path.join(parent, 'link');
  fs.mkdirSync(real);
  fs.symlinkSync(real, link);
  await assert.rejects(
    () => attachments.save(link, pngDataUrl('x'), 'owner'),
    /not a real directory/,
  );

  const store = path.join(parent, 'nested', 'store');
  const saved = await attachments.save(store, pngDataUrl('x'), 'owner');
  assert.ok(fs.existsSync(saved));
  assert.equal(fs.statSync(store).mode & 0o777, 0o700);
  assert.equal(fs.statSync(path.join(store, 'objects')).mode & 0o777, 0o700);

  const outside = path.join(parent, 'outside');
  fs.writeFileSync(outside, 'outside');
  fs.rmSync(saved);
  fs.symlinkSync(outside, saved);
  await assert.rejects(() => attachments.save(store, pngDataUrl('x'), 'owner'), /non-file/);
  await assert.rejects(() => attachments.discard(store, saved, 'owner'), /linked/);
});
