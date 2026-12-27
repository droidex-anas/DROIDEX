import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeUrl } from './browserViewport';

test('normalizeUrl opens sites and searches for everything else', () => {
  assert.equal(normalizeUrl('docs.foo.dev/path'), 'https://docs.foo.dev/path');
  assert.equal(normalizeUrl('192.168.1.5:3000'), 'https://192.168.1.5:3000');
  assert.equal(normalizeUrl('devbox:8080/app'), 'https://devbox:8080/app');
  assert.equal(normalizeUrl('google'), 'https://www.google.com/search?q=google');
  assert.equal(normalizeUrl('hey there'), 'https://www.google.com/search?q=hey%20there');
  // A login or spaces in the path keep an address an address, never a search.
  assert.equal(
    normalizeUrl('alice:secret@localhost:3000/private'),
    'http://alice:secret@localhost:3000/private',
  );
  assert.equal(normalizeUrl('example.com/my page'), 'https://example.com/my page');
  assert.equal(normalizeUrl('alice:x@bücher.de/private'), 'https://alice:x@bücher.de/private');
  assert.equal(normalizeUrl('example.com.'), 'https://example.com.');
  assert.equal(normalizeUrl('[::ffff:192.0.2.1]:8080'), 'https://[::ffff:192.0.2.1]:8080');
  assert.equal(normalizeUrl('alice:x@devbox:443/private'), 'https://alice:x@devbox:443/private');
  assert.equal(normalizeUrl('hello:world'), 'https://www.google.com/search?q=hello%3Aworld');
  assert.equal(
    normalizeUrl('email me at x@y'),
    'https://www.google.com/search?q=email%20me%20at%20x%40y',
  );
  assert.equal(
    normalizeUrl('email me at x@example.com'),
    'https://www.google.com/search?q=email%20me%20at%20x%40example.com',
  );
  assert.equal(normalizeUrl(':secret@example.com/p'), 'https://:secret@example.com/p');
  assert.equal(normalizeUrl('@handle'), 'https://www.google.com/search?q=%40handle');
  assert.equal(normalizeUrl('@alice:secret@example.com/p'), 'https://@alice:secret@example.com/p');
  assert.equal(normalizeUrl('1.2/45'), 'https://www.google.com/search?q=1.2%2F45');
  assert.equal(normalizeUrl('1.2.3.4/x'), 'https://1.2.3.4/x');
  assert.equal(normalizeUrl('localhost?x=1'), 'http://localhost?x=1');
  assert.equal(normalizeUrl('localhost#app'), 'http://localhost#app');
  assert.equal(
    normalizeUrl('site:wikipedia.org ch4@zeolite'),
    'https://www.google.com/search?q=site%3Awikipedia.org%20ch4%40zeolite',
  );
  assert.equal(
    normalizeUrl('what is 1.5 + 2'),
    'https://www.google.com/search?q=what%20is%201.5%20%2B%202',
  );
});
