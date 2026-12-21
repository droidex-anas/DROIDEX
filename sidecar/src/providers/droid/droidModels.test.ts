import assert from 'node:assert/strict';
import test from 'node:test';
import type { ModelInfo } from '@droidex/protocol';

import { routeWork, type BotLoginCatalog } from '../../bot/botRouter.js';
import { FakeFactoryRuntime } from '../../testing/fakeFactoryRuntime.js';
import { STANDARD_POOL } from './factoryUsage.js';
import { droidLoginCatalog } from './droidModels.js';

const NOW = 1_000_000;
const RESET = new Date(NOW + 3_600_000).toISOString();

// As Droid reports its catalog: no tier on any model.
const model = (id: string): ModelInfo => ({
  id,
  displayName: id,
  isCustom: false,
  supportedReasoningEfforts: ['low', 'medium', 'high'],
  defaultReasoningEffort: 'high',
});
const catalog: BotLoginCatalog = {
  defaultModelId: 'gemini-4-neon',
  models: [model('gemini-4-neon'), model('glm-5.3')],
};

// Alt's Standard pool is at its line; its Core pool has room.
const reviewOnAlt = (alt: BotLoginCatalog) =>
  routeWork({
    kind: 'review',
    depth: 'standard',
    now: NOW,
    delegation: {
      logins: [],
      pins: [],
      depthModels: [],
      unmetered: false,
      extraUsage: false,
      claudeShell: false,
      quotaShare: 90,
    },
    availability: { droid: { readiness: 'ready', models: [], profileCatalogs: { alt } } },
    limits: [
      {
        harness: 'droid',
        profile: 'alt',
        label: 'alt',
        signed_in: true,
        usage: 'known',
        state: 'room',
        five_hour_used_pct: null,
        five_hour_resets_at: null,
        weekly_used_pct: null,
        weekly_resets_at: null,
        windows: [
          { pool: STANDARD_POOL, window: 'weekly', used_pct: 100, resets_at: RESET },
          { pool: 'Droid Core', window: 'weekly', used_pct: 10, resets_at: RESET },
        ],
        extra: null,
        observedAt: NOW - 5_000,
        afterStandard: 'droid_core',
        note: null,
      },
    ],
  });

test('a Droid Alt review falls back to the Core model its daemon reports', async () => {
  const runtime = new FakeFactoryRuntime([]);
  runtime.coreModelIds.set('alt', 'glm-5.3');

  const [candidate] = reviewOnAlt(await droidLoginCatalog(runtime, catalog, 'alt')).candidates;
  assert.deepEqual(candidate?.login, { provider: 'droid', droidProfile: 'alt' });
  assert.equal(candidate.modelId, 'glm-5.3');
  assert.equal(candidate.pool, 'core');
  assert.equal(candidate.fallbackFrom, 'standard');

  // Without the daemon's answer nothing marks a Core model, so Standard's line holds.
  const withoutCore = reviewOnAlt(await droidLoginCatalog(runtime, catalog));
  assert.equal(withoutCore.candidates.length, 0);
  assert.equal(withoutCore.skipped[0]?.blockReason, 'at-line');
});
