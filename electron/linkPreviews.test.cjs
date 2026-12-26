const test = require('node:test');
const assert = require('node:assert/strict');
const { createLinkPreviews } = require('./linkPreviews.cjs');

test('a link to plain HTTP or a private host is never requested', async () => {
  const requested = [];
  const previews = createLinkPreviews({
    userAgent: 'test',
    lookup: async () => [{ address: '93.184.216.34', family: 4 }],
    fetchImpl: async (href) => {
      requested.push(href);
      return new Response('<title>Page</title>', { headers: { 'content-type': 'text/html' } });
    },
  });

  assert.equal(await previews.load('http://site.example.com/post'), null);
  assert.equal(await previews.load('https://localhost/post'), null);
  assert.equal(requested.length, 0);
});
