import assert from 'node:assert/strict';
import test from 'node:test';
import { ProcessCheckoutClaims } from './processCheckoutClaims.js';
import type { ProcessRecord } from './processTree.js';

const serverRow: ProcessRecord = {
  pid: 700,
  ppid: 600,
  startedAt: 0,
  command: 'node server.js',
};
const server = { appSessionId: 'main-chat', row: serverRow };
const table = [serverRow];

function uses(
  claims: ProcessCheckoutClaims,
  observed: (typeof server)[],
  directories: ReadonlyMap<number, string>,
  current: (typeof server)[],
  rows: readonly ProcessRecord[] = table,
): boolean {
  return claims.usesWorktree('/repo/wt', observed, directories, current, rows);
}

test('checkout claims survive a process chdir and end when that identity exits', () => {
  const claims = new ProcessCheckoutClaims();
  assert.equal(uses(claims, [server], new Map([[700, '/repo/wt']]), [server]), true);
  assert.equal(uses(claims, [server], new Map([[700, '/repo']]), [server]), true);
  assert.equal(uses(claims, [], new Map(), [], []), false);
});

test('a reparented surviving process keeps its checkout claim', () => {
  const claims = new ProcessCheckoutClaims();
  assert.equal(uses(claims, [server], new Map([[700, '/repo/wt']]), [server]), true);
  const reparented = { ...serverRow, ppid: 1 };
  assert.equal(uses(claims, [], new Map([[700, '/repo']]), [], [reparented]), true);
});

test('unknown or replaced process cwd during discovery keeps the checkout', () => {
  const claims = new ProcessCheckoutClaims();
  assert.equal(uses(claims, [server], new Map(), [server]), true);
  const replacementRow = { ...serverRow, startedAt: 5000 };
  const replacement = { ...server, row: replacementRow };
  assert.equal(
    uses(claims, [server], new Map([[700, '/repo']]), [replacement], [replacementRow]),
    true,
  );
});

test('a process outside agent ownership still pins its working checkout', () => {
  const terminalRow: ProcessRecord = {
    pid: 900,
    ppid: 1,
    startedAt: 0,
    command: '/bin/zsh',
  };
  assert.equal(
    new ProcessCheckoutClaims().usesWorktree(
      '/repo/wt',
      [],
      new Map([[900, '/repo/wt']]),
      [],
      [terminalRow],
    ),
    true,
  );
});
