const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const https = require('node:https');
const { gzipSync } = require('node:zlib');
const { createSecretConnections } = require('./secretConnections.cjs');

const KEY = 'sk-canary-7f3a9c1e-never-seen';

// The saved secrets, and in place of the internet a server that answers what
// `answer` says. Everything that would have left this computer is in `sent`.
async function setup(t, answer) {
  let secrets = [{ id: '1', name: 'ACME_KEY', value: KEY }];
  const vault = {
    loaded: async () => secrets,
    update: async (change) => {
      secrets = change(secrets);
      return true;
    },
  };
  const site = http.createServer(answer).listen(0, '127.0.0.1');
  await new Promise((resolve) => site.once('listening', resolve));
  const sent = [];
  t.mock.method(https, 'request', (options, onAnswer) => {
    sent.push(options);
    const { path, method, headers, signal } = options;
    return http.request({ port: site.address().port, path, method, headers, signal }, onAnswer);
  });
  const servers = [site];
  const listen = http.Server.prototype.listen;
  t.mock.method(http.Server.prototype, 'listen', function (...args) {
    servers.push(this);
    return listen.apply(this, args);
  });
  t.after(() => servers.forEach((server) => server.close().closeAllConnections()));

  const connections = createSecretConnections({ vault, notifyChanged: () => {} });
  const settings = await connections.connect('1', connections.siteOf('https://api.acme.test/v1'));
  const call = (url = `${settings.baseUrl}/chat`, headers = {}) =>
    fetch(url, {
      headers: { authorization: `Bearer ${settings.apiKey}`, ...headers },
      redirect: 'manual',
    });
  return { connections, settings, sent, call, forget: () => (secrets = []) };
}

test('the key reaches the allowed site and nobody else sees it, even when the site repeats it', async (t) => {
  const { settings, sent, call } = await setup(t, (request, response) => {
    // Split across writes, as a streamed answer may be.
    const text = `you sent ${request.headers.authorization}.`;
    response.setHeader('x-echo', request.headers.authorization);
    response.write(text.slice(0, 25));
    setTimeout(() => response.end(text.slice(25)), 20);
  });
  const answer = await call();

  assert.equal(await answer.text(), `you sent Bearer ${settings.apiKey}.`);
  assert.equal(answer.headers.get('x-echo'), `Bearer ${settings.apiKey}`);
  assert.equal(sent[0].hostname, 'api.acme.test');
  assert.equal(sent[0].path, '/v1/chat');
  assert.equal(sent[0].headers.authorization, `Bearer ${KEY}`);
  assert.doesNotMatch(JSON.stringify(settings), new RegExp(KEY));
});

test('a site cannot be made to keep the key or give it back in a form the scrub misses', async (t) => {
  const { settings, sent, call } = await setup(t, (request, response) => {
    if (request.url.endsWith('/moved')) response.writeHead(302, { location: '/v2' }).end();
    else if (request.url.endsWith('/zip'))
      response.writeHead(200, { 'content-encoding': 'gzip' }).end(gzipSync(KEY));
    else response.end(Buffer.from(`user:${KEY}`).toString('base64'));
  });
  assert.equal((await call(undefined, { 'x-meta': settings.apiKey })).status, 400);
  assert.equal(sent.length, 0);

  const text = await (await call(undefined, { range: 'bytes=0-9' })).text();
  assert.equal(sent[0].headers.range, undefined);
  assert.doesNotMatch(Buffer.from(text, 'base64').toString(), /canary/);
  assert.equal((await call(`${settings.baseUrl}/zip`)).status, 502);
  const moved = await call(`${settings.baseUrl}/moved`);
  assert.equal(moved.headers.get('location'), '/api.acme.test/v2');
});

test('a stand-in is refused for another site, from a web page, and once the key is gone', async (t) => {
  const { settings, sent, call, forget } = await setup(t, (_request, response) => response.end());
  const { origin } = new URL(settings.baseUrl);

  assert.equal((await call(`${origin}/evil.test/v1`)).status, 403);
  assert.equal((await call(`${origin}/api.acme.test@evil.test/v1`)).status, 403);
  assert.equal((await call(undefined, { origin: 'https://evil.test' })).status, 403);
  forget();
  assert.equal((await call()).status, 401);
  assert.equal(sent.length, 0);
});

test('a key is never sent in the clear or to this computer', async (t) => {
  const { connections, sent, call } = await setup(t, (_request, response) => response.end());

  for (const url of ['http://api.acme.test/v1', 'https://127.0.0.1/v1', 'https://[::1]/v1'])
    assert.throws(() => connections.siteOf(url));
  await call();
  const refused = await new Promise((resolve) =>
    sent[0].lookup('localhost', { all: true }, resolve),
  );
  assert.match(refused.message, /is this computer/);
});
