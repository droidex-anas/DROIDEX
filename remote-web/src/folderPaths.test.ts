import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { baseName, breadcrumb, describeListingError, joinPath } from './folderPaths';

describe('folderPaths', () => {
  it('joins Unix and Windows paths without duplicating trailing separators', () => {
    assert.equal(joinPath('/Users/alice', 'src'), '/Users/alice/src');
    assert.equal(joinPath('/', 'Users'), '/Users');
    assert.equal(joinPath('C:\\Users\\alice', 'repo'), 'C:\\Users\\alice\\repo');
    assert.equal(joinPath('C:\\', 'Users'), 'C:\\Users');
  });

  it('extracts base names for Unix and Windows paths', () => {
    assert.equal(baseName('/Users/alice/projects/droidex'), 'droidex');
    assert.equal(baseName('C:\\Users\\alice\\repo\\'), 'repo');
    assert.equal(baseName('/'), '/');
  });

  it('builds breadcrumbs anchored at Home when inside the home directory', () => {
    assert.deepEqual(breadcrumb('/Users/alice/repos/droidex', '/Users/alice'), [
      { label: 'Home', path: '/Users/alice' },
      { label: 'repos', path: '/Users/alice/repos' },
      { label: 'droidex', path: '/Users/alice/repos/droidex' },
    ]);
  });

  it('builds breadcrumbs from filesystem root or Windows drive when outside Home', () => {
    assert.deepEqual(breadcrumb('/var/log', '/Users/alice'), [
      { label: '/', path: '/' },
      { label: 'var', path: '/var' },
      { label: 'log', path: '/var/log' },
    ]);
    assert.deepEqual(breadcrumb('D:\\work\\app', 'C:\\Users\\alice'), [
      { label: 'D:', path: 'D:\\' },
      { label: 'work', path: 'D:\\work' },
      { label: 'app', path: 'D:\\work\\app' },
    ]);
  });

  it('maps filesystem and connection errors to actionable messages', () => {
    assert.equal(describeListingError('EACCES: permission denied').retryable, false);
    assert.equal(describeListingError('ENOENT: no such file or directory').retryable, false);
    assert.equal(describeListingError('ENOTDIR: not a directory').retryable, false);
    assert.equal(describeListingError('Laptop disconnected').retryable, true);
    const fallback = describeListingError('Unexpected failure');
    assert.equal(fallback.retryable, true);
    assert.equal(fallback.detail, 'Unexpected failure');
  });
});
