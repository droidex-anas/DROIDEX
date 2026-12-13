const test = require('node:test');
const assert = require('node:assert/strict');
const { createLinkPreviews } = require('./linkPreviews.cjs');

// Serves one page per URL from a public address, so only the parsing is under test.
function previewsOf(pages) {
  const requested = [];
  const previews = createLinkPreviews({
    userAgent: 'test',
    lookup: async () => [{ address: '93.184.216.34', family: 4 }],
    fetchImpl: async (href) => {
      requested.push(href);
      return new Response(pages[href], { headers: { 'content-type': 'text/html; charset=utf-8' } });
    },
  });
  return { previews, requested };
}

test('a page preview reads Open Graph first and falls back to the plain head', async () => {
  const { previews, requested } = previewsOf({
    'https://site.example.com/post': `<html><head>
      <title>Plain title</title>
      <meta name="description" content="Plain description">
      <meta property="og:title" content="Tom &amp; Jerry&#39;s   page">
      <meta content='Open Graph description' property='og:description'>
      <meta property="og:image" content="/cover.png?w=1200&amp;h=630">
    </head></html>`,
    'https://site.example.com/plain': `<title>
      Only a title
    </title><meta name="twitter:image" content="http://cdn.example.com/cover.png">`,
    'https://site.example.com/untitled': '<meta name="description" content="No title here">',
  });

  assert.deepEqual(await previews.load('https://site.example.com/post#section'), {
    title: "Tom & Jerry's page",
    description: 'Open Graph description',
    image: 'https://site.example.com/cover.png?w=1200&h=630',
  });
  // An image the renderer could not load over HTTPS is left out.
  assert.deepEqual(await previews.load('https://site.example.com/plain'), {
    title: 'Only a title',
    description: null,
    image: null,
  });
  assert.equal(await previews.load('https://site.example.com/untitled'), null);
  // Refused before any request: plain HTTP and private hosts.
  assert.equal(await previews.load('http://site.example.com/post'), null);
  assert.equal(await previews.load('https://localhost/post'), null);
  assert.equal(requested.length, 3);
});
