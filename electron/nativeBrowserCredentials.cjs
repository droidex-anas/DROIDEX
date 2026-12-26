const fs = require('node:fs');
const path = require('node:path');
const { setTimeout: wait } = require('node:timers/promises');
const { callPageScript } = require('./browserPageScript.cjs');
const { keychainProblem, SecretsRefusal } = require('./secretsFile.cjs');

// How long a login the user allowed once can be filled: long enough for a site
// that asks for the username and the password on two pages.
const GRANT_MS = 10 * 60_000;
// How long a login filled without being asked for has to land on its page.
const AUTOFILL_MS = 10_000;

// The logins of the browser's sites. The user decides on a card, or in advance
// with "always", when an agent may have one filled in; the agent never gets it.
function createNativeBrowserCredentials({ app, appName, safeStorage, dialog, getMainWindow }) {
  const CREDENTIAL_VAULT_FILE = () => path.join(app.getPath('userData'), 'browser-credentials.enc');
  const CREDENTIAL_CONSENT_FILE = () =>
    path.join(app.getPath('userData'), 'browser-credentials.consent');
  let credentialCaptureBusy = false;
  // `${browserSessionId} ${origin}` -> { username, password, until }. One that
  // was used or ran out stays, so page reads keep masking it.
  const grants = new Map();
  // guest -> what happened on the page it shows, until it loads another document.
  const pages = new WeakMap();
  const filledPasswords = new Set();

  // Whether to offer saving a login the user typed into a page: 'unset' = never
  // asked, 'enabled' = offer, 'disabled' = user said never.
  function getCredentialConsent() {
    try {
      const parsed = JSON.parse(fs.readFileSync(CREDENTIAL_CONSENT_FILE(), 'utf8'));
      return parsed && (parsed.consent === 'enabled' || parsed.consent === 'disabled')
        ? parsed.consent
        : 'unset';
    } catch {
      return 'unset';
    }
  }

  function setCredentialConsent(consent) {
    try {
      fs.mkdirSync(path.dirname(CREDENTIAL_CONSENT_FILE()), { recursive: true });
      fs.writeFileSync(CREDENTIAL_CONSENT_FILE(), JSON.stringify({ consent }), { mode: 0o600 });
    } catch {
      /* best effort */
    }
  }

  // Only a missing file is empty: a failed read must not pass for one, or the
  // next save would write over the logins it did not see.
  function loadCredentialVault() {
    let raw;
    try {
      raw = fs.readFileSync(CREDENTIAL_VAULT_FILE(), 'utf8');
    } catch (error) {
      if (error.code === 'ENOENT') return [];
      throw error;
    }
    const rows = JSON.parse(raw);
    return rows.filter(
      (row) => row && typeof row.origin === 'string' && typeof row.enc === 'string',
    );
  }

  function saveCredentialVault(rows) {
    fs.mkdirSync(path.dirname(CREDENTIAL_VAULT_FILE()), { recursive: true });
    // Renamed into place, so a crash halfway never costs the logins already saved.
    const temporary = `${CREDENTIAL_VAULT_FILE()}.tmp`;
    fs.writeFileSync(temporary, JSON.stringify(rows), { mode: 0o600, flush: true });
    fs.renameSync(temporary, CREDENTIAL_VAULT_FILE());
  }

  // The site and the user's "always" are sealed with the password: the file is
  // in a folder agents can write in, and a row moved to another site or marked
  // "always" there must not be believed.
  function saveCredential(origin, { username, password, always = false }) {
    const problem = keychainProblem(safeStorage);
    if (problem) throw new SecretsRefusal(problem);
    const enc = safeStorage
      .encryptString(JSON.stringify({ origin, username, password, always }))
      .toString('base64');
    const rows = loadCredentialVault().filter((row) => row.origin !== origin);
    rows.push({ origin, enc });
    saveCredentialVault(rows);
  }

  // Returns the decrypted credential for an origin. Callers must never forward
  // the password to the renderer or agent; it is injected in-page only.
  function readCredential(row) {
    try {
      const login = JSON.parse(safeStorage.decryptString(Buffer.from(row.enc, 'base64')));
      // Logins saved by earlier versions name no site, so they are never "always".
      if (typeof login?.password !== 'string' || (login.origin ?? row.origin) !== row.origin)
        return undefined;
      return {
        username: typeof login.username === 'string' ? login.username : '',
        password: login.password,
        always: login.origin === row.origin && login.always === true,
      };
    } catch {
      return undefined;
    }
  }

  function findCredential(origin) {
    const row = loadCredentialVault().find((entry) => entry.origin === origin);
    return row && readCredential(row);
  }

  function originFor(url) {
    try {
      const { origin, protocol } = new URL(url);
      return protocol === 'https:' || protocol === 'http:' ? origin : undefined;
    } catch {
      return undefined;
    }
  }

  async function handleCapture(_senderContents, payload) {
    if (credentialCaptureBusy) return;
    const origin = payload && typeof payload.origin === 'string' ? payload.origin : undefined;
    const password = payload && typeof payload.password === 'string' ? payload.password : '';
    if (!origin || origin === 'null' || !password) return;
    if (keychainProblem(safeStorage)) return;
    const consent = getCredentialConsent();
    if (consent === 'disabled') return;
    const existing = findCredential(origin);
    const isSame = (login) =>
      login?.password === password && login.username === (payload.username || '');
    // The sign-in card already asked whether to keep one typed there.
    if (isSame(existing) || grantsFor(origin).some((grant) => grant.password === password)) return;
    const login = {
      username: payload.username || '',
      password,
      always: existing?.always,
    };
    credentialCaptureBusy = true;
    try {
      if (consent === 'unset') {
        // First-time opt-in. The user can enable, skip for now, or never ask.
        const { response } = await dialog.showMessageBox(getMainWindow(), {
          type: 'question',
          buttons: ['Enable & save login', 'Not now', 'Never'],
          defaultId: 0,
          cancelId: 1,
          title: `Save logins in ${appName}?`,
          message: `Let ${appName} securely save logins for its browser?`,
          detail: `Logins are encrypted with your OS keychain so you stay signed in across restarts (${origin}). An agent asks you before it uses one, and ${appName} hides the password from it. You can change this in Settings.`,
        });
        if (response === 2) {
          setCredentialConsent('disabled');
          return;
        }
        if (response === 1) return; // Not now: ask again on the next sign-in.
        setCredentialConsent('enabled');
        saveCredential(origin, login);
        return;
      }
      const { response } = await dialog.showMessageBox(getMainWindow(), {
        type: 'question',
        buttons: ['Save password', 'Not now'],
        defaultId: 0,
        cancelId: 1,
        title: 'Save password',
        message: `Save this login for ${origin}?`,
        detail: `${appName} stores it encrypted with your OS keychain. An agent asks you before it uses it, and ${appName} hides the password from it.`,
      });
      if (response === 0) saveCredential(origin, login);
    } catch {
      /* dialog dismissed */
    } finally {
      credentialCaptureBusy = false;
    }
  }

  // Only a login the user always allows is filled as its page loads: an agent
  // could submit a form that was filled before the user had a say.
  async function autofill(contents) {
    if (pageOf(contents).isScripted) return;
    const origin = originFor(contents.getURL());
    const login = origin && findCredential(origin);
    if (login?.always)
      await onLoginForm(contents, {
        origin,
        login,
        needsPassword: true,
        startBy: Date.now() + AUTOFILL_MS,
      });
  }

  function pageOf(contents) {
    let page = pages.get(contents);
    if (!page) {
      page = { holdsPassword: false, fillsRunning: 0, isScripted: false, scriptsRunning: 0 };
      pages.set(contents, page);
      contents.on('did-navigate', () => {
        page.holdsPassword = false;
        page.isScripted = page.scriptsRunning > 0;
      });
    }
    return page;
  }

  /**
   * Runs an agent's script on a page. One could read a password field and
   * disguise what it found, and what it leaves behind could do so later, so a
   * page gets either scripts or a login until it loads again.
   */
  async function runScript(contents, run) {
    const page = pageOf(contents);
    if (page.holdsPassword || page.fillsRunning > 0)
      throw new Error(
        'Scripts are off while this page holds a password DROIDEX filled in. Submit the form, or reload the page if it stayed after signing in.',
      );
    page.scriptsRunning += 1;
    page.isScripted = true;
    try {
      return await run();
    } finally {
      page.scriptsRunning -= 1;
      // Also of a page that loaded while it ran.
      page.isScripted = true;
    }
  }

  // The page script fills only while the page is on the login's origin: a call
  // made while a navigation loads runs on whatever page that leads to. With no
  // `login` it only says whether a sign-in form is showing.
  async function onLoginForm(contents, request) {
    const { login, startBy } = request;
    const ask = () => callPageScript(contents, '__droidexFillCredentials', request);
    if (!login) return ask();
    const page = pageOf(contents);
    filledPasswords.add(login.password);
    // Counted apart from holdsPassword, which a navigation clears: a fill made
    // while one is under way lands on the page that follows.
    page.fillsRunning += 1;
    let form;
    try {
      // A page that goes away never answers. After startBy it fills nothing.
      const deadline = wait(startBy + 1000 - Date.now(), undefined, { ref: false });
      form = await Promise.race([ask(), deadline]);
      return form;
    } finally {
      page.fillsRunning -= 1;
      // Without an answer it may have been filled.
      if (!form || form.filled === 'password') page.holdsPassword = true;
    }
  }

  // Said with what an agent reads of a page that shows an empty password field. An
  // agent may not have loaded the sign-in tool, and would ask in the chat.
  async function signInHint(contents) {
    // The page script answers only once the page has loaded, which some never do.
    if (contents.isLoadingMainFrame()) return undefined;
    const origin = originFor(contents.getURL());
    const form =
      origin &&
      (await onLoginForm(contents, { origin, needsPassword: true }).catch(() => undefined));
    return form?.ok && form.isEmpty
      ? 'This page has a password field. If what you were asked for needs a sign-in, call browser_fill_login now: its card is how the user is asked, so do not ask in the chat first, for a login or for permission.'
      : undefined;
  }

  // Agent-blind login: the secret is decrypted here in main and handed to the
  // page script in its isolated world, never through the page's own world, and
  // nothing about it comes back to the agent. Without the user's yes for this
  // site nothing is filled, and what comes back is what to ask them.
  // `startBy` is when the agent stops waiting; the page script fills nothing
  // later, however long the page took to finish loading.
  async function fillForAgent(contents, browserSessionId, startBy) {
    const origin = originFor(contents.getURL());
    if (!origin) throw new Error('Open the page to sign in to first.');
    if (pageOf(contents).isScripted)
      throw new Error(
        'A script ran on this page, so the page has to load again before a sign-in. Reload it with browser_open, then call this again. There is no need to ask the user first.',
      );
    const saved = findCredential(origin);
    const grant = grants.get(grantKey(browserSessionId, origin));
    const granted = grant && Date.now() < grant.until ? grant : undefined;
    const login = granted ?? (saved?.always ? saved : undefined);
    const form = await onLoginForm(contents, {
      origin,
      login: login && { username: login.username, password: login.password },
      startBy,
    }).catch(() => undefined);
    if (!form?.ok)
      throw new Error(
        form?.error ||
          'No sign-in form is showing on this page. If the page is still loading, wait for it with browser_wait; otherwise open the sign-in page first.',
      );
    if (!login) return { origin, saved: Boolean(saved) };
    if (granted && form.filled === 'password') granted.until = 0;
    return undefined;
  }

  // What page reads must never show an agent: the logins of this site.
  function savedSecretsFor(url) {
    const origin = originFor(url);
    if (!origin) return [];
    return [findCredential(origin), ...grantsFor(origin)].flatMap((login) =>
      login ? [login.username, login.password] : [],
    );
  }

  const grantKey = (browserSessionId, origin) => `${browserSessionId} ${origin}`;

  function grantsFor(origin) {
    return [...grants].filter(([key]) => key.endsWith(` ${origin}`)).map(([, grant]) => grant);
  }

  /** The user's yes for one site in one browser, with the login they typed or the saved one. */
  function allow({ requestId, browserSessionId, origin }, typed) {
    const login = typed ?? findCredential(origin);
    if (!login) throw new SecretsRefusal('That login is no longer saved.');
    grants.set(grantKey(browserSessionId, origin), {
      username: login.username,
      password: login.password,
      requestId,
      until: Date.now() + GRANT_MS,
    });
  }

  /** Takes back a yes whose turn was stopped before the agent could use it. */
  function revoke(requestId) {
    for (const grant of grants.values()) if (grant.requestId === requestId) grant.until = 0;
  }

  /** A login the user adds in Settings, for the site whose address they typed. */
  function add({ site, username, password }) {
    const origin = originFor(/^https?:\/\//i.test(site) ? site : `https://${site}`);
    if (!origin)
      throw new SecretsRefusal('Enter the address of the sign-in page, such as github.com.');
    if (findCredential(origin))
      throw new SecretsRefusal(
        `A login for ${new URL(origin).host} is already saved. Delete it first.`,
      );
    saveCredential(origin, { username, password });
  }

  function setAlways({ origin, always }) {
    const login = findCredential(origin);
    if (!login) throw new SecretsRefusal('That login is no longer saved.');
    saveCredential(origin, { ...login, always });
  }

  function forgetBrowser(browserSessionId) {
    for (const key of grants.keys()) if (key.startsWith(`${browserSessionId} `)) grants.delete(key);
  }

  return {
    handleCapture,
    autofill,
    signInHint,
    fillForAgent,
    savedSecretsFor,
    runScript,
    /** Every password filled so far: a page can say one after it moved on. */
    filledPasswords: () => [...filledPasswords],
    forgetBrowser,
    logins: {
      allow,
      revoke,
      save: saveCredential,
      add,
      setAlways,
      /** For Settings: everything but the passwords. */
      list: () =>
        loadCredentialVault().flatMap((row) => {
          const login = readCredential(row);
          return login
            ? [{ origin: row.origin, username: login.username, always: login.always }]
            : [];
        }),
      remove: ({ origin }) =>
        saveCredentialVault(loadCredentialVault().filter((row) => row.origin !== origin)),
      offersToSave: () => getCredentialConsent() !== 'disabled',
      setOffersToSave: ({ enabled }) => setCredentialConsent(enabled ? 'enabled' : 'disabled'),
    },
  };
}

module.exports = { createNativeBrowserCredentials };
