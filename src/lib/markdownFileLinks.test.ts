import test from 'node:test';
import assert from 'node:assert/strict';
import { markdownFileLinkPath, schemelessSiteUrl } from './markdownFileLinks';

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

test('schemelessSiteUrl reads a host-led destination as a web page', () => {
  assert.equal(schemelessSiteUrl('example.com/docs'), 'https://example.com/docs');
  assert.equal(schemelessSiteUrl('www.example.com'), 'https://www.example.com');
  assert.equal(schemelessSiteUrl('Menu.Item'), null);
  assert.equal(schemelessSiteUrl('next.js'), null);
  assert.equal(schemelessSiteUrl('docs/a.md'), null);
  assert.equal(schemelessSiteUrl('https://example.com/x'), null);
});
