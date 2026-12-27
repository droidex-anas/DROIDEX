// Brings sign-ins from another browser on this Mac into DROIDEX's own: the
// cookies of the sites the user picks. Which sites a profile has is readable
// as is; the cookies themselves are encrypted with a key in the Keychain, so
// macOS asks the user before anything is read, and only once they import.

const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { SecretsRefusal } = require('./secretsFile.cjs');

// `app` is its name in Applications; `folder` is in ~/Library/Application
// Support; `key` names the Keychain item.
const BROWSERS = {
  chrome: { name: 'Chrome', app: 'Google Chrome', folder: 'Google/Chrome', key: 'Chrome' },
  arc: { name: 'Arc', app: 'Arc', folder: 'Arc/User Data', key: 'Arc' },
  brave: {
    name: 'Brave',
    app: 'Brave Browser',
    folder: 'BraveSoftware/Brave-Browser',
    key: 'Brave',
  },
  edge: { name: 'Edge', app: 'Microsoft Edge', folder: 'Microsoft Edge', key: 'Microsoft Edge' },
  vivaldi: { name: 'Vivaldi', app: 'Vivaldi', folder: 'Vivaldi', key: 'Vivaldi' },
};
const PROFILE_ID = /^(Default|Profile \d{1,4})$/;
// Chromium keeps times as microseconds since 1601.
const EPOCH_OFFSET_SECONDS = 11_644_473_600;
// From this version on, a value is sealed together with a hash of its host.
const HOST_BOUND_VERSION = 24;
const SAME_SITE = { 0: 'no_restriction', 1: 'lax', 2: 'strict' };
// How sites name the cookie that keeps someone signed in.
const SIGN_IN_NAME = /sess|auth|token|sid\b|sid$|login|logged|jwt|account|user/i;

const execFileAsync = promisify(execFile);

function createBrowserSignInImport({
  cookieStore,
  homeDir = os.homedir(),
  readKey = readKeychainKey,
}) {
  const rootOf = (browser) =>
    path.join(homeDir, 'Library', 'Application Support', BROWSERS[browser].folder);

  /** The browsers on this Mac that can be read, each with its profiles, the last used first. */
  async function browsers() {
    if (process.platform !== 'darwin') return [];
    const found = await Promise.all(
      Object.entries(BROWSERS).map(async ([id, { name, app }]) => ({
        id,
        name,
        app,
        profiles: await profilesOf(id),
      })),
    );
    return found.filter(({ profiles }) => profiles.length > 0);
  }

  async function profilesOf(browser) {
    let profile;
    try {
      const state = await fs.readFile(path.join(rootOf(browser), 'Local State'), 'utf8');
      ({ profile } = JSON.parse(state));
    } catch {
      return []; // Not installed, or never opened.
    }
    const profiles = [];
    for (const [id, info] of Object.entries(profile?.info_cache ?? {})) {
      if (!PROFILE_ID.test(id) || !(await cookieFile(browser, id))) continue;
      profiles.push({ id, name: typeof info?.name === 'string' && info.name ? info.name : id });
    }
    const isLast = ({ id }) => Number(id === profile.last_used);
    return profiles.sort((a, b) => isLast(b) - isLast(a) || a.name.localeCompare(b.name));
  }

  async function cookieFile(browser, profile) {
    for (const place of ['Network/Cookies', 'Cookies']) {
      const file = path.join(rootOf(browser), profile, place);
      if (
        await fs.stat(file).then(
          (info) => info.isFile(),
          () => false,
        )
      )
        return file;
    }
    return undefined;
  }

  // Read from a copy, since the browser keeps its own file locked while it runs.
  async function readCookies({ browser, profile }, read) {
    if (!Object.hasOwn(BROWSERS, browser) || !PROFILE_ID.test(profile))
      throw new SecretsRefusal('Choose a browser and a profile.');
    const { name } = BROWSERS[browser];
    const file = await cookieFile(browser, profile);
    if (!file) throw new SecretsRefusal(`That ${name} profile is no longer there.`);
    const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'droidex-sign-ins-'));
    let database;
    try {
      const copy = path.join(folder, 'Cookies');
      await fs.copyFile(file, copy);
      // Changes the browser has not folded into its file yet; there may be none.
      for (const rest of ['-journal', '-wal'])
        await fs.copyFile(file + rest, copy + rest).catch(() => undefined);
      const { DatabaseSync } = require('node:sqlite');
      database = new DatabaseSync(copy);
      return read(database);
    } catch (error) {
      console.error('[sign-ins] could not read %s cookies: %s', name, error.message);
      throw new SecretsRefusal(`${name}'s sign-ins could not be read. Quit ${name} and try again.`);
    } finally {
      database?.close();
      await fs.rm(folder, { recursive: true, force: true });
    }
  }

  /** The sites a profile has cookies for, the ones it is probably signed in to first. */
  async function sites(source) {
    const rows = await readCookies(source, (database) =>
      database
        .prepare(
          `SELECT host_key AS domain, name, is_httponly AS httpOnly,
                  CAST(last_access_utc AS TEXT) AS usedAt
             FROM cookies
            WHERE top_frame_site_key = ''
              AND (has_expires = 0
                   OR expires_utc > (unixepoch() + ${String(EPOCH_OFFSET_SECONDS)}) * 1000000)`,
        )
        .all(),
    );
    return bySite(rows).sort(
      (a, b) => Number(b.signedIn) - Number(a.signedIn) || b.usedAt - a.usedAt,
    );
  }

  /**
   * Copies the cookies of `chosen` sites into a profile of DROIDEX's browser,
   * replacing what it has for them. A site whose sign-in does not make it across keeps what it had.
   */
  async function importSites({ browser, profile, sites: chosen, into }) {
    const { version, rows, siteOf } = await readCookies({ browser, profile }, (database) => {
      const all = database
        .prepare(
          `SELECT host_key AS domain, name, value, encrypted_value, path,
                  CAST(expires_utc AS TEXT) AS expires, has_expires,
                  is_secure, is_httponly, samesite
             FROM cookies WHERE top_frame_site_key = ''`,
        )
        .all();
      const meta = database.prepare("SELECT value FROM meta WHERE key = 'version'").get();
      const siteOf = siteFinder(all);
      const wanted = new Set(chosen);
      return {
        version: Number(meta?.value),
        siteOf,
        rows: all.filter((row) => wanted.has(siteOf(row.domain))),
      };
    });
    const key = rows.some((row) => row.encrypted_value.length > 0)
      ? await readKey(BROWSERS[browser])
      : undefined;
    const cookies = rows.flatMap((row) => {
      const value = decrypt(row, key, version);
      const cookie = value === undefined ? undefined : cookieFrom(row, value);
      return cookie ? [cookie] : [];
    });
    const store = cookieStore(into);
    const current = await store.get({});
    const sites = [];
    for (const site of new Set(cookies.map(({ domain }) => siteOf(domain)))) {
      const isOnSite = ({ domain }) => siteOf(domain) === site;
      if (await replaceCookies(store, current.filter(isOnSite), cookies.filter(isOnSite)))
        sites.push(site);
    }
    await store.flushStore();
    if (sites.length === 0)
      throw new SecretsRefusal(
        `Nothing could be imported from ${BROWSERS[browser].name}. Those sign-ins may have ended.`,
      );
    return { sites };
  }

  // The old ones go first, so a site never sees half of one sign-in and half of
  // another. They come back when the new sign-in is refused.
  async function replaceCookies(store, before, cookies) {
    await removeCookies(store, before);
    let isBrought = false;
    // Its sign-in may have ended, or be one this key does not open.
    let isRefused = before.some(isSignInCookie) && !cookies.some(({ isSignIn }) => isSignIn);
    for (const { details, isSignIn } of cookies)
      await store.set(details).then(
        () => (isBrought = true),
        () => (isRefused ||= isSignIn),
      );
    if (isBrought && !isRefused) return true;
    await removeCookies(store, cookies);
    for (const { domain, hostOnly, ...cookie } of before)
      await store
        .set({
          ...cookie,
          url: urlOf({ domain, ...cookie }),
          // Left out for a cookie only its own host gets, or it would widen.
          ...(hostOnly ? {} : { domain }),
        })
        .catch(() => undefined);
    return false;
  }

  async function removeCookies(store, cookies) {
    for (const cookie of cookies) await store.remove(urlOf(cookie), cookie.name);
  }

  /** The sites a profile of DROIDEX's own browser is probably signed in to. */
  async function signedInSites(profile) {
    return bySite(await cookieStore(profile).get({}))
      .filter(({ signedIn }) => signedIn)
      .map(({ site }) => site)
      .sort();
  }

  /** Signs a profile out of a site by removing its cookies. */
  async function forget({ profile, site }) {
    const store = cookieStore(profile);
    const current = await store.get({});
    const siteOf = siteFinder(current);
    await removeCookies(
      store,
      current.filter(({ domain }) => siteOf(domain) === site),
    );
    await store.flushStore();
  }

  return { browsers, sites, importSites, signedInSites, forget };
}

const hostOf = (domain) => domain.replace(/^\./, '').toLowerCase();
const urlOf = ({ secure, domain, path: at }) =>
  `${secure ? 'https' : 'http'}://${hostOf(domain)}${at}`;
const isSignInCookie = ({ name, httpOnly }) => Boolean(httpOnly) && SIGN_IN_NAME.test(name);

/**
 * Says which site a cookie's domain belongs to, among `cookies`: the widest
 * domain above it that has a cookie of its own. Browsers refuse one for a whole
 * ending such as co.uk, so that is never wider than a single site.
 */
function siteFinder(cookies) {
  const wide = new Set(
    cookies.filter(({ domain }) => domain.startsWith('.')).map(({ domain }) => hostOf(domain)),
  );
  return (domain) => {
    const labels = hostOf(domain).split('.');
    const parents = labels.map((_, index) => labels.slice(index).join('.'));
    return parents.findLast((parent) => wide.has(parent)) ?? hostOf(domain);
  };
}

function bySite(cookies) {
  const siteOf = siteFinder(cookies);
  const found = new Map();
  for (const cookie of cookies) {
    const site = siteOf(cookie.domain);
    const entry = found.get(site) ?? { site, signedIn: false, usedAt: 0 };
    entry.signedIn ||= isSignInCookie(cookie);
    const { usedAt } = cookie;
    entry.usedAt = Math.max(entry.usedAt, usedAt ? unixSeconds(usedAt) * 1000 : 0);
    found.set(site, entry);
  }
  return [...found.values()];
}

const unixSeconds = (time) => Number(time) / 1e6 - EPOCH_OFFSET_SECONDS;

function cookieFrom(row, value) {
  const secure = row.is_secure === 1;
  const expirationDate = row.has_expires === 1 ? unixSeconds(row.expires) : undefined;
  if (expirationDate !== undefined && expirationDate <= Date.now() / 1000) return undefined;
  const { domain, name, path: at } = row;
  const httpOnly = row.is_httponly === 1;
  return {
    domain,
    name,
    path: at,
    secure,
    isSignIn: isSignInCookie({ name, httpOnly }),
    details: {
      url: urlOf({ secure, domain, path: at }),
      name,
      value,
      path: at,
      secure,
      httpOnly,
      sameSite: SAME_SITE[row.samesite] ?? 'unspecified',
      // Left out for a cookie only its own host gets, as `__Host-` ones must be.
      ...(domain.startsWith('.') ? { domain } : {}),
      ...(expirationDate === undefined ? {} : { expirationDate }),
    },
  };
}

/** The cookie's value, or undefined when this key does not open it. */
function decrypt(row, key, version) {
  const sealed = Buffer.from(row.encrypted_value);
  if (sealed.length === 0) return row.value;
  if (sealed.subarray(0, 3).toString() !== 'v10') return undefined;
  try {
    const decipher = crypto.createDecipheriv('aes-128-cbc', key, Buffer.alloc(16, ' '));
    const plain = Buffer.concat([decipher.update(sealed.subarray(3)), decipher.final()]);
    if (version < HOST_BOUND_VERSION) return plain.toString('utf8');
    const host = crypto.createHash('sha256').update(row.domain).digest();
    return plain.subarray(0, host.length).equals(host)
      ? plain.subarray(host.length).toString('utf8')
      : undefined;
  } catch {
    return undefined;
  }
}

// Asking for the item is what brings up macOS's own prompt.
async function readKeychainKey({ name, key }) {
  let password;
  try {
    const { stdout } = await execFileAsync(
      '/usr/bin/security',
      ['find-generic-password', '-w', '-a', key, '-s', `${key} Safe Storage`],
      { timeout: 120_000 },
    );
    password = stdout.trimEnd();
  } catch {
    // The error carries nothing the user needs, and it can name the item.
    throw new SecretsRefusal(
      `macOS did not give access to ${name}'s sign-ins, so nothing was imported.`,
    );
  }
  return crypto.pbkdf2Sync(password, 'saltysalt', 1003, 16, 'sha1');
}

module.exports = { createBrowserSignInImport };
