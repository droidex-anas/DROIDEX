import assert from 'node:assert/strict';
import test from 'node:test';
import { ProcessCheckoutClaims } from './processCheckoutClaims.js';

const server = {
  appSessionId: 'main-chat',
  row: { pid: 700, ppid: 600, startedAt: 0, command: 'node server.js' },
};

test('checkout claims survive a process chdir and end when that identity exits', () => {
  const claims = new ProcessCheckoutClaims();
  assert.equal(
    claims.usesWorktree('/repo/wt', [server], new Map([[700, '/repo/wt']]), [server]),
    true,
  );
  assert.equal(
    claims.usesWorktree('/repo/wt', [server], new Map([[700, '/repo']]), [server]),
    true,
  );
  const replacement = { ...server, row: { ...server.row, startedAt: 5000 } };
  assert.equal(
    claims.usesWorktree('/repo/wt', [replacement], new Map([[700, '/repo']]), [replacement]),
    false,
  );
});

test('unknown or replaced process cwd during discovery keeps the checkout', () => {
  const claims = new ProcessCheckoutClaims();
  assert.equal(claims.usesWorktree('/repo/wt', [server], new Map(), [server]), true);
  const replacement = { ...server, row: { ...server.row, startedAt: 5000 } };
  assert.equal(
    claims.usesWorktree('/repo/wt', [server], new Map([[700, '/repo']]), [replacement]),
    true,
  );
});
