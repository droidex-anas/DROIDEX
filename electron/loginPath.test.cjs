const assert = require('node:assert/strict');
const test = require('node:test');
const { mergeLoginPath } = require('./loginPath.cjs');

test('merges only the marked PATH, keeping login entries first and dropping duplicates and empties', () => {
  const stdout = 'startup banner\n<start>/opt/bin::/usr/bin:/opt/bin<end>logout banner\n';
  assert.equal(
    mergeLoginPath(stdout, '<start>', '<end>', ':/bin:/usr/bin:/sbin:/bin:'),
    '/opt/bin:/usr/bin:/bin:/sbin',
  );
});

test('requires both markers in order', () => {
  assert.equal(mergeLoginPath('/opt/bin<end>', '<start>', '<end>', '/bin'), null);
  assert.equal(mergeLoginPath('<end><start>/opt/bin', '<start>', '<end>', '/bin'), null);
});
