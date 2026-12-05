import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { filterSessionListSummaries } from '../../../sidecar/src/sessionListFilter.js';
import { sessionSummary } from '../../../sidecar/src/testing/sessionSummaryFixture.js';

const nothingIsAppOwned = () => false;

test('hidden probe: relative workspace and session paths match canonically', () => {
  const page = filterSessionListSummaries(
    [sessionSummary({ appSessionId: 'relative-match', cwd: './relative-checkout', updatedAt: 10 })],
    { workspaceCwds: ['relative-checkout'] },
    nothingIsAppOwned,
  );
  assert.deepEqual(
    page.sessions.map((row) => row.appSessionId),
    ['relative-match'],
  );
});

test('hidden probe: symlinked workspace aliases share one canonical group', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'droidex-agent-context-probe-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const real = join(root, 'real-checkout');
  const alias = join(root, 'alias-checkout');
  mkdirSync(real);
  symlinkSync(real, alias);

  const page = filterSessionListSummaries(
    [sessionSummary({ appSessionId: 'aliased-match', cwd: alias, updatedAt: 10 })],
    { workspaceCwds: [real] },
    nothingIsAppOwned,
  );
  assert.deepEqual(
    page.sessions.map((row) => row.appSessionId),
    ['aliased-match'],
  );
});
