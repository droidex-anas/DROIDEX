// The user's side of the browser's sign-ins: `window.droidex.signIns`. Like the
// secrets handlers, registered on ipcMain directly, so neither a paired Remote
// browser nor an agent can reach them; only the main window's top frame can.

const { SecretsRefusal, failureMessage } = require('./agentSecrets.cjs');

const MAX_SITES = 5_000;
// A host as a cookie names it, which may be an IPv6 address or have a _ in it.
const SITE = /^[a-z0-9._:[\]-]{1,253}$/;

function registerBrowserSignInsIpc({ ipcMain, assertRenderer, logins, profiles, signInImport }) {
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
  handle('sign-ins-import', async ({ browser, profile, sites, into, newProfile }) => {
    if (!Array.isArray(sites) || !sites.length || sites.length > MAX_SITES || !sites.every(isSite))
      throw new SecretsRefusal('Choose the sites to import.');
    const id = newProfile ? profiles.create({ name: newProfile }).id : into;
    try {
      return {
        ...(await signInImport.importSites({ browser, profile, sites, into: id })),
        into: id,
      };
    } catch (error) {
      // Nothing came over, so no empty profile stays behind.
      if (newProfile) await profiles.remove({ id });
      throw error;
    }
  });
  handle('sign-ins-signed-in', ({ profile }) => signInImport.signedInSites(profile));
  handle('sign-ins-forget', ({ profile, site }) => {
    if (!isSite(site)) throw new SecretsRefusal('Choose a site.');
    return signInImport.forget({ profile, site });
  });
  handle('browser-profiles', profiles.list);
  handle('browser-profiles-keep-pages', profiles.keepPages);
  handle('browser-profiles-create', profiles.create);
  handle('browser-profiles-rename', profiles.rename);
  handle('browser-profiles-remove', profiles.remove);
  handle('browser-profiles-use', profiles.use);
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
