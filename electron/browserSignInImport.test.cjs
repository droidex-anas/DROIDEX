const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { createBrowserSignInImport } = require('./browserSignInImport.cjs');

const KEY = crypto.pbkdf2Sync('test key', 'saltysalt', 1003, 16, 'sha1');
const NEXT_YEAR = BigInt(Date.now() + 365 * 86_400_000) * 1000n + 11_644_473_600_000_000n;

function seal(host, value) {
  const cipher = crypto.createCipheriv('aes-128-cbc', KEY, Buffer.alloc(16, ' '));
  const hash = crypto.createHash('sha256').update(host).digest();
  return Buffer.concat([
    Buffer.from('v10'),
    cipher.update(Buffer.concat([hash, Buffer.from(value)])),
    cipher.final(),
  ]);
}

// A profile in the shape Chrome keeps it, and a cookie store that only remembers.
function setup(t, cookies, { readKey = async () => KEY, refuses = () => false } = {}) {
  const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'droidex-sign-ins-test-'));
  t.after(() => fs.rmSync(homeDir, { recursive: true, force: true }));
  const root = path.join(homeDir, 'Library/Application Support/Google/Chrome');
  fs.mkdirSync(path.join(root, 'Default/Network'), { recursive: true });
  fs.writeFileSync(
    path.join(root, 'Local State'),
    JSON.stringify({ profile: { last_used: 'Default', info_cache: { Default: { name: 'Me' } } } }),
  );
  const database = new DatabaseSync(path.join(root, 'Default/Network/Cookies'));
  database.exec(`
    CREATE TABLE meta (key TEXT, value TEXT);
    INSERT INTO meta VALUES ('version', '24');
    CREATE TABLE cookies (host_key TEXT, top_frame_site_key TEXT, name TEXT, value TEXT,
      encrypted_value BLOB, path TEXT, expires_utc INTEGER, has_expires INTEGER,
      is_secure INTEGER, is_httponly INTEGER, samesite INTEGER, last_access_utc INTEGER);
  `);
  const insert = database.prepare(
    `INSERT INTO cookies VALUES (?, ?, ?, '', ?, '/', ?, 1, 1, 1, 1, ?)`,
  );
  for (const { host, name = 'session', value = 'v', partition = '', sealed } of cookies)
    insert.run(host, partition, name, sealed ?? seal(host, value), NEXT_YEAR, NEXT_YEAR);
  database.close();

  const jar = [];
  const store = {
    get: async () =>
      jar.map(({ url, ...cookie }) => ({
        ...cookie,
        domain: cookie.domain ?? new URL(url).hostname,
        hostOnly: cookie.domain === undefined,
      })),
    set: async (cookie) => {
      if (refuses(cookie)) throw new Error('refused');
      jar.push(cookie);
    },
    remove: async (url, name) => {
      const at = jar.findIndex((cookie) => cookie.name === name && cookie.url === url);
      if (at >= 0) jar.splice(at, 1);
    },
    flushStore: async () => undefined,
  };
  const signIns = createBrowserSignInImport({ cookieStore: () => store, homeDir, readKey });
  return { signIns, jar };
}

const DEFAULT = { browser: 'chrome', profile: 'Default' };
const onMac = { skip: process.platform !== 'darwin' };

test(
  'sites are listed without the key, a host under the widest domain that has a cookie',
  onMac,
  async (t) => {
    const { signIns } = setup(
      t,
      [
        { host: '.mail.example' },
        { host: 'inbox.mail.example' },
        { host: 'ads.example', name: 'visits' },
      ],
      { readKey: async () => assert.fail('listing must not ask for the key') },
    );
    assert.deepEqual(await signIns.browsers(), [
      { id: 'chrome', name: 'Chrome', profiles: [{ id: 'Default', name: 'Me' }] },
    ]);
    const sites = await signIns.sites(DEFAULT);
    assert.deepEqual(
      sites.map(({ site, signedIn }) => [site, signedIn]),
      [
        ['mail.example', true],
        ['ads.example', false],
      ],
    );
  },
);

test(
  'only the chosen sites come over, and a value sealed for another host never does',
  onMac,
  async (t) => {
    const { signIns, jar } = setup(t, [
      { host: '.mail.example', value: 'mine' },
      { host: 'mail.example', name: '__Host-id', value: 'exact' },
      { host: 'notmail.example', value: 'unchosen' },
      { host: 'a.mail.example', name: 'moved', sealed: seal('b.mail.example', 'stolen') },
      { host: 'a.mail.example', name: 'embedded', partition: 'https://other.example' },
    ]);
    jar.push({
      url: 'https://mail.example/',
      name: 'old',
      path: '/',
      secure: true,
      value: 'stale',
    });

    assert.deepEqual(await signIns.importSites({ ...DEFAULT, sites: ['mail.example'] }), {
      sites: ['mail.example'],
    });
    assert.deepEqual(
      jar.map(({ name, value, domain }) => ({ name, value, domain })),
      [
        { name: 'session', value: 'mine', domain: '.mail.example' },
        { name: '__Host-id', value: 'exact', domain: undefined },
      ],
    );
    assert.ok(jar.every(({ secure, httpOnly }) => secure && httpOnly));
  },
);

test(
  'a host listed apart from the chosen site stays behind, and keeps what it had',
  onMac,
  async (t) => {
    const { signIns, jar } = setup(t, [{ host: 'site.example' }, { host: 'mail.site.example' }]);
    const mail = { url: 'https://mail.site.example/', name: 'here', path: '/', secure: true };
    jar.push({ ...mail, value: 'kept' });
    await signIns.importSites({ ...DEFAULT, sites: ['site.example'] });
    await signIns.forget({ site: 'site.example' });
    assert.deepEqual(jar, [{ ...mail, value: 'kept' }]);
  },
);

test('a site whose sign-in is refused keeps the one it had', onMac, async (t) => {
  const { signIns, jar } = setup(
    t,
    [{ host: '.mail.example' }, { host: '.mail.example', name: 'theme' }],
    { refuses: ({ name, value }) => name === 'session' && value === 'v' },
  );
  const before = { name: 'session', path: '/', secure: true, value: 'kept' };
  jar.push({ ...before, url: 'https://mail.example/' });
  await assert.rejects(
    signIns.importSites({ ...DEFAULT, sites: ['mail.example'] }),
    /Nothing could be imported/,
  );
  assert.deepEqual(jar, [{ ...before, url: 'https://mail.example/' }]);
});

test('a refused Keychain prompt changes nothing', onMac, async (t) => {
  const { signIns, jar } = setup(t, [{ host: '.mail.example' }], {
    readKey: async () => {
      throw new Error('refused');
    },
  });
  jar.push({ url: 'https://mail.example/', name: 'here', path: '/', secure: true, value: 'kept' });
  await assert.rejects(signIns.importSites({ ...DEFAULT, sites: ['mail.example'] }), /refused/);
  assert.equal(jar.length, 1);
  await assert.rejects(signIns.sites({ browser: 'chrome', profile: '../../x' }));
});
