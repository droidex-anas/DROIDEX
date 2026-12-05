/** Bounded eviction for unpinned draft objects; sent history is never budget-evicted. */

const fsp = require('node:fs/promises');
const path = require('node:path');
const { liveCount } = require('./attachmentLiveRefs.cjs');

const MAX_DRAFT_BYTES = 512 * 1024 * 1024;

// Reconciliation proves which persisted drafts this boot still uses; live refs
// cannot represent renderers that existed before this process started.
const bootRetainedDrafts = new Map();

function rememberBootRetainedDrafts(storeDir, names) {
  if (names.size === 0) return;
  let retained = bootRetainedDrafts.get(storeDir);
  if (!retained) {
    retained = new Set();
    bootRetainedDrafts.set(storeDir, retained);
  }
  for (const name of names) retained.add(name);
}

function forgetBootRetainedDraft(storeDir, name) {
  const retained = bootRetainedDrafts.get(storeDir);
  if (!retained) return;
  retained.delete(name);
  if (retained.size === 0) bootRetainedDrafts.delete(storeDir);
}

async function enforceDraftBudget(storeDir, objectsDir, manifest, protectedName = null) {
  const rows = [];
  let total = 0;
  for (const [name, entry] of Object.entries(manifest.objects)) {
    if (entry.state !== 'draft') continue;
    try {
      const stats = await fsp.lstat(path.join(objectsDir, name));
      if (stats.isSymbolicLink() || !stats.isFile()) continue;
      rows.push({ name, size: stats.size, referencedAt: entry.lastReferencedAt });
      total += stats.size;
    } catch (error) {
      if (!error || error.code !== 'ENOENT') throw error;
      delete manifest.objects[name];
      forgetBootRetainedDraft(storeDir, name);
    }
  }
  if (total <= MAX_DRAFT_BYTES) return;
  rows.sort((a, b) => a.referencedAt - b.referencedAt);
  for (const row of rows) {
    if (total <= MAX_DRAFT_BYTES) break;
    // Live process references and drafts restored during this boot win over
    // age. Stale manifest refs from a prior run do not: they are exactly what
    // the budget exists to bound.
    if (
      row.name === protectedName ||
      liveCount(storeDir, row.name) > 0 ||
      bootRetainedDrafts.get(storeDir)?.has(row.name)
    )
      continue;
    await fsp.rm(path.join(objectsDir, row.name), { force: true });
    delete manifest.objects[row.name];
    total -= row.size;
  }
}

module.exports = { enforceDraftBudget, forgetBootRetainedDraft, rememberBootRetainedDrafts };
