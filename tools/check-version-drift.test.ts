import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { findVersionDrift, majorOf } from './check-version-drift.mjs';

describe('check-version-drift', () => {
  it('parses major versions from semver ranges', () => {
    assert.equal(majorOf('^19.0.0'), 19);
    assert.equal(majorOf('~3.4.19'), 3);
    assert.equal(majorOf('8.5.28'), 8);
    assert.equal(majorOf('latest'), null);
  });

  it('passes when overlapping dependencies share the same major version', () => {
    const violations = findVersionDrift([
      { path: 'package.json', manifest: { dependencies: { react: '^19.0.0' } } },
      { path: 'sidecar/package.json', manifest: { dependencies: { react: '19.2.7' } } },
    ]);
    assert.deepEqual(violations, []);
  });

  it('flags unapproved major-version drift across manifests', () => {
    const violations = findVersionDrift([
      { path: 'package.json', manifest: { devDependencies: { typescript: '^5.6.0' } } },
      { path: 'sidecar/package.json', manifest: { devDependencies: { typescript: '^4.9.5' } } },
    ]);
    assert.equal(violations.length, 1);
    assert.match(violations[0], /typescript: conflicting major versions/);
  });

  it('respects explicitly allowlisted major-version splits', () => {
    const violations = findVersionDrift(
      [
        { path: 'package.json', manifest: { dependencies: { zod: '^4.1.11' } } },
        { path: 'sidecar/package.json', manifest: { dependencies: { zod: '^3.25.76' } } },
      ],
      new Map([['zod', new Set([3, 4])]]),
    );
    assert.deepEqual(violations, []);
  });
});
