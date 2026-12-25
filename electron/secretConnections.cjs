// Saved keys that programs use without holding them. The user allows one key
// for one site; the program's config then gets a loopback address and a
// stand-in instead of the key. A request to that address leaves for that site
// with the stand-in swapped for the key here, in main, so the value is never
// on disk, in the sidecar, or in front of an agent. A stand-in is worth
// nothing except to this listener, for that one site, until the user turns it
// off or deletes the key.

const crypto = require('node:crypto');
const dns = require('node:dns');
const http = require('node:http');
const https = require('node:https');
const net = require('node:net');
const os = require('node:os');
const { Transform } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const { SecretsRefusal } = require('./secretsFile.cjs');

const HOST = '127.0.0.1';
// The stand-in counts only as a credential: alone, or after a scheme. Anywhere
// else the site may keep what it is sent, such as in an object's metadata, and
// show the key to whoever asks for it later.
const CREDENTIAL = /^(?:[\w-]+ )?(droidex-key-[\w-]{43})$/;
const CREDENTIAL_HEADERS = new Set([
  'authorization',
  'api-key',
  'apikey',
  'x-api-key',
  'x-api-token',
  'x-auth-token',
  'x-goog-api-key',
  'x-subscription-token',
  'xi-api-key',
  'private-token',
]);
// The app that ran before an update or a restart may still hold the port.
const RETRY_LISTEN_MS = 15_000;
// When a key was last used is for the Settings list. Writing it on every
// request would be a disk write per request.
const LAST_USED_STEP_MS = 60_000;
const NOT_FORWARDED = new Set([
  'host',
  'connection',
  'keep-alive',
  'proxy-connection',
  'proxy-authorization',
  'te',
  'trailer',
  'upgrade',
  // A compressed answer, or one asked for in slices, could not be searched for the key.
  'accept-encoding',
  'range',
  'if-range',
]);
const NOT_RETURNED = new Set(['connection', 'keep-alive', 'content-length', 'transfer-encoding']);

/** `vault` is the saved secrets' file; each secret's connections are kept on its own record. */
function createSecretConnections({ vault, notifyChanged }) {
  let listening = null;

  /** The site a base URL names, or a refusal the agent can act on. */
  function siteOf(url) {
    let parsed;
    try {
      parsed = new URL(url);
    } catch {
      throw new SecretsRefusal(
        'Give the full base URL of the API, such as https://api.example.com/v1.',
      );
    }
    if (parsed.protocol !== 'https:')
      throw new SecretsRefusal('A saved key is only sent over https.');
    if (parsed.username || parsed.password || parsed.search || parsed.hash)
      throw new SecretsRefusal('Give only the base URL, without a login, a query or a fragment.');
    // An address on this computer could be the agent's own server.
    if (net.isIP(parsed.hostname) || parsed.hostname.startsWith('['))
      throw new SecretsRefusal('Give the name of the site, not an IP address.');
    return parsed;
  }

  function programSettings(connection, site) {
    return {
      baseUrl: `http://${HOST}:${String(connection.port)}/${site.host}${site.pathname.replace(/\/$/, '')}`,
      apiKey: connection.standIn,
    };
  }

  /** What a program needs to use the key with this site, if the user already allowed that. */
  function existing(secret, site) {
    const connection = secret.connections?.find(({ origin }) => origin === site.origin);
    return connection ? programSettings(connection, site) : null;
  }

  /** Called once the user allowed it, for the very secret they were asked about. */
  async function connect(id, site) {
    const port = await listen(savedPort(await vault.loaded()));
    const connection = {
      origin: site.origin,
      standIn: `droidex-key-${crypto.randomBytes(32).toString('base64url')}`,
      port,
    };
    let settings;
    await vault.update((secrets) => {
      const secret = secrets.find((candidate) => candidate.id === id);
      if (!secret) throw new SecretsRefusal('That secret is no longer saved.');
      settings = existing(secret, site);
      if (settings) return secrets;
      settings = programSettings(connection, site);
      const connections = [...(secret.connections ?? []), connection];
      return secrets.map((candidate) =>
        candidate === secret ? { ...secret, connections } : candidate,
      );
    });
    notifyChanged();
    return settings;
  }

  /** Listens again after a restart, on the port the programs' configs name. */
  async function start() {
    try {
      const port = savedPort(await vault.loaded());
      if (port !== undefined) await listen(port);
    } catch (error) {
      console.error('[secrets] %s', error.message);
      setTimeout(() => void start(), RETRY_LISTEN_MS).unref();
    }
  }

  function listen(port) {
    listening ??= new Promise((resolve, reject) => {
      const server = http.createServer((request, response) => {
        forward(request, response).catch((error) => fail(response, error));
      });
      const refuse = (error) => {
        listening = null;
        reject(
          error.code === 'EADDRINUSE'
            ? new SecretsRefusal(
                `Another program is using port ${String(port)}, which DROIDEX keeps for your keys. Quit it, then try again.`,
              )
            : error,
        );
      };
      server.once('error', refuse);
      server.listen(port ?? 0, HOST, () => {
        server.off('error', refuse);
        server.on('error', (error) => console.error('[secrets] %s', error.message));
        resolve(server.address().port);
      });
    });
    return listening;
  }

  async function forward(request, response) {
    // A web page can reach loopback too, but not without one of these giving it away.
    const { port } = request.socket.address();
    if (request.headers.origin !== undefined || request.headers.host !== `${HOST}:${String(port)}`)
      throw new Refused(403, 'Web pages cannot use the keys saved in DROIDEX.');
    // Its answer repeats the request, key included.
    if (request.method === 'TRACE') throw new Refused(405, 'TRACE is not supported.');

    const presented = Object.entries(request.headers).map(credential).find(Boolean);
    if (!presented)
      throw new Refused(401, 'Send the api_key as the key, such as in Authorization: Bearer.');
    const { secret, connection } = findStandIn(await vault.loaded(), presented) ?? {};
    if (!secret)
      throw new Refused(
        401,
        'This key was turned off in DROIDEX. Ask to use it again with secret_connect.',
      );
    const target = URL.parse(`https://${request.url.slice(1)}`);
    if (target?.origin !== connection.origin)
      throw new Refused(403, `This key may only be used with ${new URL(connection.origin).host}.`);
    markUsed(secret);

    const headers = { 'accept-encoding': 'identity' };
    for (const [name, value] of Object.entries(request.headers)) {
      if (NOT_FORWARDED.has(name)) continue;
      if (credential([name, value]) === presented)
        headers[name] = value.replace(presented, () => secret.value);
      else if (value.includes('droidex-key-'))
        throw new Refused(400, `The api_key only works as the key, not in ${name}.`);
      else headers[name] = value;
    }
    const hungUp = new AbortController();
    response.on('close', () => hungUp.abort());
    const answer = await new Promise((resolve, reject) => {
      const outgoing = https.request(
        {
          hostname: target.hostname,
          port: target.port || 443,
          path: `${target.pathname}${target.search}`,
          method: request.method,
          headers,
          lookup: lookupElsewhere,
          rejectUnauthorized: true,
          signal: hungUp.signal,
        },
        resolve,
      );
      outgoing.on('error', reject);
      // An answer that switches protocols ends the request without an error.
      outgoing.on('close', () => reject(new Error('The site closed the connection.')));
      pipeline(request, outgoing).catch(reject);
    });

    if ((answer.headers['content-encoding'] ?? 'identity') !== 'identity') {
      answer.destroy();
      throw new Refused(502, `${target.host} only answers compressed, which DROIDEX cannot check.`);
    }
    const spelled = spellings(secret.value);
    const hide = (value) => value.replace(spelled.pattern, () => presented);
    const returned = {};
    for (const [name, value] of Object.entries(answer.headers)) {
      if (!NOT_RETURNED.has(name))
        returned[name] = Array.isArray(value) ? value.map(hide) : hide(value);
    }
    // Followed by the program, not here, and only through here on the same site.
    const next = returned.location && URL.parse(returned.location, target);
    if (next?.origin === target.origin)
      returned.location = `/${next.host}${next.pathname}${next.search}${next.hash}`;
    response.writeHead(answer.statusCode, returned);
    await pipeline(answer, hideInStream(spelled, presented), response);
  }

  function markUsed({ id, lastUsedAt }) {
    if (Date.now() - (lastUsedAt ?? 0) < LAST_USED_STEP_MS) return;
    vault
      .update((secrets) =>
        secrets.map((secret) =>
          secret.id === id ? { ...secret, lastUsedAt: Date.now() } : secret,
        ),
      )
      .then(notifyChanged)
      .catch((error) => console.error('[secrets] %s', error.message));
  }

  return { siteOf, existing, connect, start };
}

class Refused extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

/** In the shape most API clients print, so the user reads why instead of a bare code. */
function fail(response, error) {
  if (response.headersSent || response.destroyed) {
    response.destroy();
    return;
  }
  const message =
    error instanceof Refused || error instanceof SecretsRefusal
      ? error.message
      : `DROIDEX could not reach the site (${error.code ?? 'no answer'}).`;
  response.writeHead(error.status ?? 502, { 'content-type': 'application/json' });
  response.end(JSON.stringify({ error: { type: 'droidex', message } }));
}

function savedPort(secrets) {
  return secrets.flatMap((secret) => secret.connections ?? [])[0]?.port;
}

function findStandIn(secrets, presented) {
  const given = digest(presented);
  for (const secret of secrets) {
    const connection = secret.connections?.find(({ standIn }) =>
      crypto.timingSafeEqual(digest(standIn), given),
    );
    if (connection) return { secret, connection };
  }
  return undefined;
}

function digest(text) {
  return crypto.createHash('sha256').update(text).digest();
}

/** The stand-in a header carries as its credential. */
function credential([name, value]) {
  return CREDENTIAL_HEADERS.has(name) ? CREDENTIAL.exec(value)?.[1] : undefined;
}

// A site that repeats the key in its answer must not hand it to the agent. As
// in sidecar/src/secrets/scrub.ts, this catches the usual spellings, not a site
// set on disguising it. Bytes are read as latin1, one character each.
function spellings(value) {
  const bytes = Buffer.from(value);
  const base64 = bytes.toString('base64').replace(/=+$/, '');
  const url = encodeURIComponent(value);
  const json = JSON.stringify(value).slice(1, -1);
  const all = [
    value,
    json,
    json.replaceAll('/', '\\/'),
    url,
    url.replace(/%[0-9A-F]{2}/g, (escape) => escape.toLowerCase()),
    base64,
    bytes.toString('base64url'),
    bytes.toString('hex'),
    bytes.toString('hex').toUpperCase(),
    // Partway into a base64 group, as after "user:" in Basic auth, only the middle is fixed.
    ...[1, 2].map((offset) =>
      Buffer.concat([Buffer.alloc(offset), bytes])
        .toString('base64')
        .slice(4, -4),
    ),
  ].map((text) => Buffer.from(text).toString('latin1'));
  const longestFirst = [...new Set(all)].sort((a, b) => b.length - a.length);
  return {
    longestFirst,
    pattern: new RegExp(
      longestFirst.map((text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'),
      'g',
    ),
  };
}

// Text waits only while it could still be the start of the key, so a streamed
// answer keeps streaming.
function hideInStream({ longestFirst, pattern }, standIn) {
  let held = '';
  return new Transform({
    transform(chunk, _encoding, done) {
      const text = held + chunk.toString('latin1');
      let out = '';
      let from = 0;
      for (const match of text.matchAll(pattern)) {
        out += text.slice(from, match.index) + standIn;
        from = match.index + match[0].length;
      }
      const rest = text.slice(from);
      let keep = Math.min(rest.length, longestFirst[0].length - 1);
      while (keep > 0 && !longestFirst.some((spelling) => spelling.startsWith(rest.slice(-keep))))
        keep -= 1;
      held = rest.slice(rest.length - keep);
      done(null, Buffer.from(out + rest.slice(0, rest.length - keep), 'latin1'));
    },
    flush(done) {
      done(null, Buffer.from(held, 'latin1'));
    },
  });
}

// A public name can point back at this computer, where an agent could run the
// server that receives the key.
function lookupElsewhere(hostname, options, callback) {
  dns.lookup(hostname, options, (error, address, family) => {
    const found = Array.isArray(address) ? address.map((entry) => entry.address) : [address];
    if (!error && found.some(isThisComputer))
      callback(new SecretsRefusal(`${hostname} is this computer, so the key was not sent.`));
    else callback(error, address, family);
  });
}

const loopback = new net.BlockList();
loopback.addSubnet('127.0.0.0', 8, 'ipv4');
loopback.addSubnet('0.0.0.0', 8, 'ipv4');
loopback.addAddress('::1', 'ipv6');
loopback.addAddress('::', 'ipv6');

function isThisComputer(address) {
  return (
    loopback.check(address, net.isIPv6(address) ? 'ipv6' : 'ipv4') ||
    Object.values(os.networkInterfaces()).some((entries) =>
      entries.some((entry) => entry.address === address),
    )
  );
}

module.exports = { createSecretConnections };
