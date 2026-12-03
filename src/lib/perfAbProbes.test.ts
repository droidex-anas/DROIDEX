import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { runAbProbes } from './perfAbProbes';

test('A/B probes emit every required metric label even when a tree is unreadable', async (t) => {
  const treeRoot = await mkdtemp(join(tmpdir(), 'droidex-ab-probes-'));
  t.after(async () => rm(treeRoot, { recursive: true, force: true }));

  const result = await runAbProbes(treeRoot);
  const emitted = new Set(result.metrics.map((metric) => metric.id));
  for (const id of [
    'feed.mountedRowsAt10k',
    'feed.eventsRebuiltPerDelta',
    'feed.rowVisitsPerTailDeltaAt10k',
    'terminal.deliveriesPerFlood',
    'childPreview.unchangedProjectionMs',
    'childPreview.unchangedOneLineProjectionMs',
    'markdown.perDeltaRenderMs',
    'sidecar.readyMs',
    'sidecar.firstSessionsListMs',
  ]) {
    assert.ok(emitted.has(id), `missing metric ${id}`);
  }
});
