import test from 'node:test';
import assert from 'node:assert/strict';
import { markdownFileLinkPath } from './markdownFileLinks';

test('markdownFileLinkPath resolves citation targets and drops line suffixes', () => {
  assert.equal(markdownFileLinkPath('file:///repo/src/index.ts:42', '/repo'), '/repo/src/index.ts');
  assert.equal(markdownFileLinkPath('/repo/My%20File.ts:42:5', '/repo'), '/repo/My File.ts');
  assert.equal(
    markdownFileLinkPath('file:///repo/literal%2520file.ts', '/repo'),
    '/repo/literal%20file.ts',
  );
  assert.equal(markdownFileLinkPath('src/index.ts:42', '/repo'), '/repo/src/index.ts');
});

test('markdownFileLinkPath leaves web links and unsafe workspace escapes alone', () => {
  assert.equal(markdownFileLinkPath('//github.com/org/repo/pull/1', '/repo'), null);
  assert.equal(markdownFileLinkPath('https://github.com/org/repo/pull/1', '/repo'), null);
  assert.equal(markdownFileLinkPath('mailto:person@example.com', '/repo'), null);
  assert.equal(markdownFileLinkPath('../outside.ts', '/repo'), null);
});
