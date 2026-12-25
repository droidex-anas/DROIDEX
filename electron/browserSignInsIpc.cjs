// The user's side of the browser's sign-ins: `window.droidex.signIns`. Like the
// secrets handlers, registered on ipcMain directly, so neither a paired Remote
// browser nor an agent can reach them; only the main window's top frame can.

const { SecretsRefusal, failureMessage } = require('./agentSecrets.cjs');

const MAX_SITES = 5_000;
// A host as a cookie names it, which may be an IPv6 address or have a _ in it.
const SITE = /^[a-z0-9._:[\]-]{1,253}$/;

function registerBrowserSignInsIpc({ ipcMain, assertRenderer, logins, signInImport }) {
  // Answers `{ ok: true, value }`, or `{ ok: false, error }` with a sentence to show.
  function handle(channel, action) {
    ipcMain.handle(channel, async (event, payload) => {
      assertRenderer(event);
      try {
        return { ok: true, value: await action(payload) };
      } catch (error) {
        return { ok: false, error: failureMessage(error) };
      }
    });
  }

  handle('sign-ins-browsers', () => signInImport.browsers());
  handle('sign-ins-sites', signInImport.sites);
  handle('sign-ins-import', ({ browser, profile, sites }) => {
    if (!Array.isArray(sites) || !sites.length || sites.length > MAX_SITES || !sites.every(isSite))
      throw new SecretsRefusal('Choose the sites to import.');
    return signInImport.importSites({ browser, profile, sites });
  });
  handle('sign-ins-signed-in', () => signInImport.signedInSites());
  handle('sign-ins-forget', ({ site }) => {
    if (!isSite(site)) throw new SecretsRefusal('Choose a site.');
    return signInImport.forget({ site });
  });
  handle('sign-ins-logins', () => ({ logins: logins.list(), offers: logins.offersToSave() }));
  handle('sign-ins-add-login', ({ site, username, password }) => {
    if (![site, username, password].every((text) => typeof text === 'string' && text.trim()))
      throw new SecretsRefusal('Fill in the site, the username and the password.');
    logins.add({ site: site.trim(), username: username.trim(), password });
  });
  handle('sign-ins-remove-login', ({ origin }) => logins.remove({ origin }));
  handle('sign-ins-set-always', ({ origin, always }) =>
    logins.setAlways({ origin, always: always === true }),
  );
  handle('sign-ins-set-offers', ({ enabled }) =>
    logins.setOffersToSave({ enabled: enabled === true }),
  );
}

const isSite = (site) => typeof site === 'string' && SITE.test(site);

module.exports = { registerBrowserSignInsIpc };
