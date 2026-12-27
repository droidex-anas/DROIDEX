import test from 'node:test';
import assert from 'node:assert/strict';
import { markdownFileLinkPath } from './markdownFileLinks';

test('markdownFileLinkPath leaves web links and unsafe workspace escapes alone', () => {
  assert.equal(markdownFileLinkPath('//github.com/org/repo/pull/1', '/repo'), null);
  assert.equal(markdownFileLinkPath('https://github.com/org/repo/pull/1', '/repo'), null);
  assert.equal(markdownFileLinkPath('mailto:person@example.com', '/repo'), null);
  assert.equal(markdownFileLinkPath('../outside.ts', '/repo'), null);
});
