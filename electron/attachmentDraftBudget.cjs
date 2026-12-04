/** Bounded eviction for unpinned draft objects; sent history is never budget-evicted. */

const fsp = require('node:fs/promises');
const path = require('node:path');
const { liveCount } = require('./attachmentLiveRefs.cjs');

const MAX_DRAFT_BYTES = 512 * 1024 * 1024;

async function enforceDraftBudget(storeDir, objectsDir, manifest) {
  const rows = [];
  let total = 0;
  for (const [name, entry] of Object.entries(manifest.objects)) {
    if (entry.state !== 'draft') continue;
    try {
      const stats = await fsp.lstat(path.join(objectsDir, name));
      if (stats.isSymbolicLink() || !stats.isFile()) continue;
      rows.push({ name, size: stats.size, referencedAt: entry.lastReferencedAt });
      total += stats.size;
    } catch {
      delete manifest.objects[name];
    }
  }
  if (total <= MAX_DRAFT_BYTES) return;
  rows.sort((a, b) => a.referencedAt - b.referencedAt);
  for (const row of rows) {
    if (total <= MAX_DRAFT_BYTES) break;
    // Live process references win over age. Stale manifest refs from a prior
    // run do not: they are exactly what the budget exists to bound.
    if (liveCount(storeDir, row.name) > 0) continue;
    await fsp.rm(path.join(objectsDir, row.name), { force: true });
    delete manifest.objects[row.name];
    total -= row.size;
  }
}

module.exports = { enforceDraftBudget };
