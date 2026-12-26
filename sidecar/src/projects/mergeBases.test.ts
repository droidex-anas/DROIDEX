import assert from 'node:assert/strict';
import test from 'node:test';

import type { GhRunner } from '../pullRequests/prSnapshot.js';
import { mergesElsewhere } from './mergeBases.js';

/** GitHub with one repository, whose default branch is `trunk`, and the base each of its pull requests from `task` has. */
function github(bases: Record<string, string>): GhRunner {
  return (args) => {
    if (args[0] === 'pr') return Promise.resolve(`https://github.com/o/r/pull/${args.at(-1)}\n`);
    const [, number = ''] = /^repos\/o\/r\/pulls\/(\d+)$/.exec(args[3]) ?? [];
    const base = bases[number];
    if (!base) return Promise.reject(new Error('GitHub does not know it.'));
    return Promise.resolve(JSON.stringify([base, 'trunk', 'task']));
  };
}

test('only merges that all go into a branch other than a default one need no user', async () => {
  const gh = github({ 1: 'integration', 2: 'topic', 3: 'main', 4: 'master', 5: 'trunk' });
  for (const [expected, ...numbers] of [
    [true, '1'],
    [true, '1', '2'],
    [false, '3'],
    [false, '4'],
    [false, '5'],
    [false, '1', '5'],
    [false, '1', '6'],
  ] as [boolean, ...string[]][]) {
    const merges = numbers.map((pr) => ({ pr, cwd: '/repo' }));
    assert.equal(await mergesElsewhere(gh, merges), expected, numbers.join(', '));
  }
  // A merge that deletes the branch it takes may delete only the agent's own.
  assert.equal(await mergesElsewhere(gh, [{ pr: '1', head: 'task' }]), true);
  assert.equal(await mergesElsewhere(gh, [{ pr: '1', head: 'mine' }]), false);
});
