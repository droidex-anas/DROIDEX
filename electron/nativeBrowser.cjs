const path = require('node:path');
const {
  normalizeBrowserConsoleMessage,
  redactBrowserDiagnosticUrl,
  redactBrowserPageUrl,
} = require('./browserDiagnostics.cjs');
const { createBrowserProfiles } = require('./browserProfiles.cjs');
const { createBrowserGuests } = require('./browserGuests.cjs');
const { createBrowserInterruptions } = require('./browserInterruptions.cjs');
const { runWithWebContentsDebugger } = require('./nativeBrowserEmulation.cjs');
const { mountDevice } = require('./browserDevice.cjs');
const { createNativeBrowserUrlPolicy } = require('./nativeBrowserUrls.cjs');
const { createNativeBrowserCredentials } = require('./nativeBrowserCredentials.cjs');
const { createBrowserDevTools } = require('./browserDevTools.cjs');
const { createBrowserPreview } = require('./browserPreview.cjs');
const { createNativeBrowserPage } = require('./nativeBrowserPage.cjs');
const { createNativeBrowserViewFactory } = require('./nativeBrowserView.cjs');

// A profile's persistent partition keeps cookies and localStorage alive across
// reloads, dev-server restarts, and app restarts so the user does not have to
// sign in again every time.
// A development build cannot read the installed app's encrypted cookies and
// would drop them, so on a shared profile it keeps its own.
const partitionFor = (app) =>
  app.isPackaged ? 'persist:droidex-browser' : 'persist:droidex-browser-dev';
const VIEWPORT_MODES = ['fit', 'desktop', 'laptop', 'tablet', 'mobile'];
const SLOW_LOAD_MS = 3_000;
const LOADED_AGAIN =
  'The page has been loaded again since you last used it, as after a long sleep: what was typed or opened on it may be gone, and old refs no longer work.';

// Pages live in <webview> guests the app renderer mounts and unmounts; main
// keeps one entry per browser session with the page's URL, history, logs and
// design state, and drives the guest bound to it. When the renderer unmounts a
// guest (or the app renderer reloads), the entry remembers its URL and the next
// guest bound to the session loads it again.
function createNativeBrowserManager(options) {
  const profiles = createBrowserProfiles({
    filePath: () => path.join(options.app.getPath('userData'), 'browser-profiles.json'),
    basePartition: partitionFor(options.app),
  });
  const nativeBrowsers = new Map();
  const loadWaiters = new Map(); // browserSessionId -> Set<(loaded) => void>
  const urls = createNativeBrowserUrlPolicy({
    appName: options.appName,
    getHostAppUrl: options.getHostAppUrl,
  });
  const credentials = createNativeBrowserCredentials({
    app: options.app,
    appName: options.appName,
    safeStorage: options.safeStorage,
    dialog: options.dialog,
    getMainWindow: options.getMainWindow,
  });
  const guests = createBrowserGuests({
    partitionOf: profiles.partitionOfPage,
    preloadPath: options.preloadPath,
    onBound: bindNativeBrowserGuest,
  });
  const interruptions = createBrowserInterruptions({
    findEntry: findNativeBrowserEntryForWebContents,
    // Electron needs the answer at once, so the app waits for it.
    askToLeave: () =>
      options.dialog.showMessageBoxSync(options.getMainWindow(), {
        message: 'Leave this page?',
        detail: 'Changes you made may not be saved.',
        buttons: ['Leave', 'Stay'],
        defaultId: 0,
        cancelId: 1,
      }) === 0,
    // Nobody waits any longer for a page that will not come.
    onStayed: forgetLoadWaiters,
    redactUrl: redactBrowserPageUrl,
  });
  const views = createNativeBrowserViewFactory({
    session: options.session,
    partitionOf: profiles.partitionOfPage,
    normalizeBrowserConsoleMessage,
    redactBrowserDiagnosticUrl,
    urls,
    loadUrl: loadNativeBrowserUrl,
    interruptions,
    emitLoaded: emitNativeBrowserLoaded,
    emitLoadFailed: emitNativeBrowserLoadFailed,
    applyDesignState: (entry) => page.applyDesignState(entry),
    autofill: (contents) =>
      credentials
        .autofill(contents)
        .catch((error) => console.error('[browser] no login was filled: %s', error.message)),
    onCrashed: reportNativeBrowserCrash,
    onInput: options.onBrowserInput,
    listEntries: () => nativeBrowsers.values(),
  });
  const devTools = createBrowserDevTools({
    isHostAppUrl: urls.isHostAppUrl,
    runWithWebContentsDebugger,
    savedSecretsFor: (url) => credentials.savedSecretsFor(url),
  });
  const page = createNativeBrowserPage({
    appName: options.appName,
    ensureEntry: ensureNativeBrowserEntry,
    restoreForAction: requireLoadedGuest,
    liveContents,
    credentials,
    interruptions,
    devTools,
    runWithWebContentsDebugger,
    sendToRenderer: options.sendToRenderer,
    isWatched: (browserSessionId) => preview.isWatched(browserSessionId),
    findEntryForContents: findNativeBrowserEntryForWebContents,
    isFetching: views.isFetching,
    nativeImage: options.nativeImage,
  });

  const preview = createBrowserPreview({
    liveContentsOf: (browserSessionId) => liveContents(nativeBrowsers.get(browserSessionId)),
    runWithWebContentsDebugger,
    sendToRenderer: options.sendToRenderer,
  });

  function ensureNativeBrowserEntry(browserSessionId) {
    browserSessionId = urls.normalizeNativeBrowserSessionId(browserSessionId);
    let entry = nativeBrowsers.get(browserSessionId);
    if (!entry) {
      entry = views.createEntry(browserSessionId);
      nativeBrowsers.set(browserSessionId, entry);
    }
    return entry;
  }

  function liveContents(entry) {
    const contents = entry?.contents;
    return contents && !contents.isDestroyed() ? contents : undefined;
  }

  // The renderer asks for a guest before it mounts one; the token it gets back
  // is the only way that guest can attach. After an app restart main knows no
  // URL or size for the page, so the ones the renderer saved are taken up
  // again: the URL if allowed, the size's name for the device it asks for.
  function reserveNativeBrowser(browserSessionId, host, savedUrl, savedMode) {
    const entry = ensureNativeBrowserEntry(browserSessionId);
    if (!entry.targetUrl && savedUrl && urls.isAllowedUrl(savedUrl)) entry.targetUrl = savedUrl;
    if (!entry.viewportMode && VIEWPORT_MODES.includes(savedMode)) entry.viewportMode = savedMode;
    return guests.reserve(entry.browserSessionId, host);
  }

  function releaseNativeBrowser(browserSessionId) {
    const entry = nativeBrowsers.get(urls.normalizeNativeBrowserSessionId(browserSessionId));
    if (!entry) return;
    const released = guests.release(entry.browserSessionId);
    entry.contents = null;
    preview.sync(entry.browserSessionId);
    entry.shown = false;
    forgetLoad(entry);
    forgetLoadWaiters(entry);
    return released;
  }

  function bindNativeBrowserGuest(browserSessionId, contents) {
    const entry = ensureNativeBrowserEntry(browserSessionId);
    forgetLoad(entry);
    // Nobody waiting on a guest's next load hears about its replacement's loads.
    forgetLoadWaiters(entry);
    const restoreUrl = urls.restorableUrlForEntry(entry, entry.targetUrl);
    views.bindGuest(entry, contents);
    preview.sync(entry.browserSessionId);
    // The device first, so a site sees it from its first request and script.
    // Until the guest has it the entry counts as loading, an open waits for it
    // and takes the saved page's place, and the blank page a touch device is
    // set up on is not reported as the browser's page.
    const setup = { contents, restoreUrl, ready: mountDevice(contents, entry) };
    entry.setup = setup;
    const restored = setup.ready.then(() => {
      if (entry.setup === setup) entry.setup = null;
      // A load started meanwhile is the page now; otherwise the saved one returns.
      if (entry.loadingPromise !== restored) return undefined;
      entry.loadingPromise = null;
      if (setup.restoreUrl && liveContents(entry) === contents) {
        if (entry.seen) entry.notes.push(LOADED_AGAIN);
        entry.seen = undefined;
        return loadNativeBrowserUrl(entry, setup.restoreUrl, { force: true });
      }
      return undefined;
    });
    entry.loadingPromise = restored;
  }

  // A load belongs to the guest that started it; a new guest starts afresh.
  function forgetLoad(entry) {
    entry.loadingUrl = null;
    entry.loadingPromise = null;
    entry.setup = null;
  }

  function forgetLoadWaiters(entry) {
    for (const settle of [...(loadWaiters.get(entry.browserSessionId) ?? [])]) settle(undefined);
  }

  async function waitForGuest(browserSessionId) {
    const entry = ensureNativeBrowserEntry(browserSessionId);
    if (!liveContents(entry)) await guests.waitForGuest(entry.browserSessionId);
    return entry;
  }

  function rejectCrashed(entry) {
    if (entry.crashed) throw new Error(`The ${options.appName} browser page crashed. Reload it.`);
    return entry;
  }

  async function requireNativeBrowserGuest(browserSessionId) {
    return rejectCrashed(await waitForGuest(browserSessionId));
  }

  // Page actions run against the restored page, not the blank one before it.
  // A failed load can start a retry before it settles, so wait for the
  // current one until none is left. The browser may have been closed meanwhile.
  async function waitForLoadedGuest(browserSessionId) {
    const entry = await waitForGuest(browserSessionId);
    while (entry.loadingPromise) await entry.loadingPromise;
    if (nativeBrowsers.get(entry.browserSessionId) !== entry)
      throw new Error(`${options.appName} browser is not open.`);
    return entry;
  }

  async function requireLoadedGuest(browserSessionId) {
    return rejectCrashed(await waitForLoadedGuest(browserSessionId));
  }

  // Resolves once no guest of the entry is still taking its device. With
  // `replacing`, the saved page gives way to what the caller loads next.
  async function deviceReady(entry, replacing = false) {
    while (entry.setup) {
      const { setup } = entry;
      if (replacing) setup.restoreUrl = null;
      await setup.ready;
      if (entry.setup === setup) entry.setup = null;
    }
  }

  // `before` runs right before the page moves, and throws when it should not.
  async function openNativeBrowser(browserSessionId, url, before) {
    const entry = await requireNativeBrowserGuest(browserSessionId);
    urls.rejectHostAppUrl(url);
    url = urls.normalizeNativeBrowserUrl(entry, url);
    urls.validateUrl(url);
    entry.failedRestoreUrl = null;
    // A guest still taking its device loads this page once it has it, in place
    // of its saved one. The browser may have been closed, or the caller have
    // given up, while this waited.
    await deviceReady(entry, true);
    if (nativeBrowsers.get(entry.browserSessionId) !== entry)
      throw new Error(`${options.appName} browser is not open.`);
    before?.();
    entry.notes = entry.notes.filter((note) => note !== LOADED_AGAIN);
    const { error } = await loadNativeBrowserUrl(entry, url, { force: true });
    // A load that something else replaced, or that became a download, has not failed.
    if (error && !urls.isLoadAbortError(error) && !(await interruptions.becameDownload(entry)))
      throw new Error(`The page did not load: ${error.message}`);
  }

  // Only an open browser is shown or hidden: the renderer hides a page it
  // closes after main has already forgotten it.
  function setNativeBrowserShown(browserSessionId, shown) {
    const entry = nativeBrowsers.get(urls.normalizeNativeBrowserSessionId(browserSessionId));
    if (!entry || entry.shown === Boolean(shown)) return;
    entry.shown = Boolean(shown);
    if (entry.state.designMode) void page.applyDesignState(entry);
  }

  async function closeNativeBrowser(browserSessionId) {
    const entry = nativeBrowsers.get(urls.normalizeNativeBrowserSessionId(browserSessionId));
    if (!entry) return true;
    // A restore still waiting on the guest's setup never runs, and an action
    // still waiting on the page never reaches it.
    forgetLoad(entry);
    preview.watch(entry.browserSessionId, false);
    const released = guests.release(entry.browserSessionId);
    entry.contents = null;
    credentials.forgetBrowser(entry.browserSessionId);
    nativeBrowsers.delete(entry.browserSessionId);
    await released;
    return !nativeBrowsers.has(entry.browserSessionId);
  }

  // Its page starts over on the profile: a guest cannot change the one it has.
  // The renderer mounts the next guest, which loads the same address.
  async function putOnProfile(browserSessionId, id) {
    const entry = nativeBrowsers.get(browserSessionId);
    if (!entry) return;
    const contents = liveContents(entry);
    // The pane goes on showing it, so nothing else would say so again.
    const { shown } = entry;
    const released = releaseNativeBrowser(browserSessionId);
    entry.shown = shown;
    entry.notes.push(
      `The user switched the browser to its “${profiles.nameOf(id)}” profile, which has other sign-ins.`,
    );
    await released;
    if (contents && !contents.isDestroyed()) contents.close();
  }

  function useProfile({ browserSessionId, id }) {
    profiles.use({ browserSessionId, id });
    if (browserSessionId) return putOnProfile(browserSessionId, id);
  }

  /** Returns the pages that have to be mounted again. */
  async function removeProfile({ id }) {
    const ses = options.session.fromPartition(profiles.partitionOf(id));
    const moved = profiles.remove({ id });
    const first = profiles.list().firstId;
    await Promise.all(moved.map((sessionId) => putOnProfile(sessionId, first)));
    await Promise.all([ses.clearStorageData(), ses.clearCache()]);
    return moved;
  }

  // Reload never waits for a load: it is how a stalled, failed or crashed page
  // recovers. A load still in flight or a failed restore starts over. `before`
  // runs right before the page moves, and throws when it should not.
  async function reloadNativeBrowser(browserSessionId, before) {
    const entry = await waitForGuest(browserSessionId);
    // A guest still taking its device finishes that first, so the page is asked
    // for as that device. The browser may have been closed meanwhile.
    await deviceReady(entry);
    const contents = nativeBrowsers.get(entry.browserSessionId) === entry && liveContents(entry);
    if (!contents) throw new Error(`${options.appName} browser is not open.`);
    before?.();
    interruptions.userActed(entry);
    entry.crashed = false;
    const pendingUrl = entry.loadingUrl === entry.targetUrl ? entry.loadingUrl : null;
    const retryUrl = entry.failedRestoreUrl ?? pendingUrl;
    if (retryUrl) {
      entry.failedRestoreUrl = null;
      forgetLoad(entry);
      return loadNativeBrowserUrl(entry, retryUrl, { force: true });
    }
    if (contents.getURL()) entry.targetUrl = contents.getURL();
    contents.reload();
  }

  // `before` runs right before the page moves.
  async function navigateNativeBrowserHistory(browserSessionId, direction, before) {
    const entry = await requireLoadedGuest(browserSessionId);
    const contents = liveContents(entry);
    if (!contents) throw new Error(`${options.appName} browser is not open.`);
    const history = contents.navigationHistory;
    if (!history) return false;
    interruptions.userActed(entry);
    if (direction === 'back') {
      if (!history.canGoBack()) return false;
      before?.();
      history.goBack();
    } else {
      if (!history.canGoForward()) return false;
      before?.();
      history.goForward();
    }
    return true;
  }

  // Reload with a browser page focused reloads that page, never the app shell,
  // which would destroy every mounted page.
  function reloadFocusedNativeBrowser(focusedContents) {
    const browserSessionId = focusedContents && guests.sessionIdFor(focusedContents);
    if (!browserSessionId) return false;
    void reloadNativeBrowser(browserSessionId).catch(() => undefined);
    return true;
  }

  function findNativeBrowserEntryForWebContents(contents) {
    const browserSessionId = guests.sessionIdFor(contents);
    return browserSessionId ? nativeBrowsers.get(browserSessionId) : undefined;
  }

  function historyOf(entry) {
    const history = liveContents(entry)?.navigationHistory;
    return {
      canGoBack: history?.canGoBack() ?? false,
      canGoForward: history?.canGoForward() ?? false,
    };
  }

  // The user takes the page to themselves, or gives it back. Answers where it
  // is, asleep or not, without waiting for it.
  function handOver(browserSessionId, userControl) {
    const entry = ensureNativeBrowserEntry(browserSessionId);
    entry.isUsers = userControl;
    if (!userControl) entry.agentsSince = Date.now();
    interruptions.handedOver(entry);
    const contents = liveContents(entry);
    // The target may be a page it never got to; the page it shows is where it is.
    const url = urls.restorableUrlForEntry(entry, contents?.getURL()) ?? entry.targetUrl;
    if (!url) return undefined;
    return { url, title: contents?.getTitle(), ...historyOf(entry) };
  }

  function passkeyRefused(contents) {
    const browserSessionId = guests.sessionIdFor(contents);
    const entry = nativeBrowsers.get(browserSessionId);
    if (!entry) return;
    interruptions.refusePasskey(entry);
    options.sendToRenderer('native-browser-passkey-refused', {
      browserSessionId,
      url: contents.getURL(),
    });
  }

  function emitNativeBrowserLoaded(entry, url, { isSamePage = false } = {}) {
    const event = { browserSessionId: entry.browserSessionId, url, ...historyOf(entry) };
    options.sendToRenderer('native-browser-loaded', event);
    for (const settle of [...(loadWaiters.get(entry.browserSessionId) ?? [])])
      settle(event, isSamePage);
  }

  // The next page load in a session, once there is a page to read, or undefined
  // when none has come after `timeoutMs`.
  function nextNativeBrowserLoad(browserSessionId, timeoutMs) {
    const id = urls.normalizeNativeBrowserSessionId(browserSessionId);
    return new Promise((resolve) => {
      const waiters = loadWaiters.get(id) ?? new Set();
      loadWaiters.set(id, waiters);
      const timer = setTimeout(() => settle(undefined), timeoutMs);
      function settle(event, isSamePage) {
        clearTimeout(timer);
        waiters.delete(settle);
        if (waiters.size === 0 && loadWaiters.get(id) === waiters) loadWaiters.delete(id);
        const contents = liveContents(nativeBrowsers.get(id));
        const isNewPage = event && !isSamePage && contents;
        resolve(isNewPage ? loaded(contents).then(() => event) : event);
      }
      waiters.add(settle);
    });
  }

  function emitNativeBrowserLoadFailed(entry, url, error, crashed = false) {
    options.sendToRenderer('native-browser-load-failed', {
      browserSessionId: entry.browserSessionId,
      url,
      error,
      crashed,
    });
  }

  function reportNativeBrowserCrash(entry, details) {
    const reason = String(details?.reason || 'unknown');
    if (reason === 'clean-exit') return;
    console.error(
      `Browser page exited: browserSession=${entry.browserSessionId} reason=${reason} exitCode=${details?.exitCode}`,
    );
    emitNativeBrowserLoadFailed(
      entry,
      urls.restorableUrlForEntry(entry, entry.targetUrl) ?? 'about:blank',
      reason,
      true,
    );
  }

  async function loadNativeBrowserUrl(entry, url, loadOptions = {}) {
    url = urls.normalizeNativeBrowserUrl(entry, url);
    const contents = liveContents(entry);
    if (!contents) return { ok: false };
    if (url === 'about:blank' && contents.getURL() === 'about:blank') return { ok: true };
    if (!loadOptions.force && contents.getURL() === url) return { ok: true };
    if (entry.loadingUrl === url && entry.loadingPromise) return entry.loadingPromise;
    entry.targetUrl = url;
    const load = loadPage(contents, url)
      .then(() => {
        if (liveContents(entry) !== contents || urls.isChromeErrorUrl(contents.getURL()))
          return { ok: false };
        return { ok: true };
      })
      .catch((err) => {
        // Only the current load may forget its URL; a superseded one was aborted.
        if (entry.loadingPromise === load && entry.targetUrl === url) entry.targetUrl = null;
        if (!contents.isDestroyed() && !urls.isLoadAbortError(err))
          console.error(`failed to load browser URL: ${err.message}`);
        return { ok: false, error: err };
      })
      .finally(() => {
        if (entry.loadingPromise === load) {
          entry.loadingPromise = null;
          entry.loadingUrl = null;
        }
      });
    entry.loadingUrl = url;
    entry.loadingPromise = load;
    return load;
  }

  function closeAllNativeBrowsers() {
    preview.forget();
    for (const entry of nativeBrowsers.values()) {
      forgetLoad(entry);
      guests.release(entry.browserSessionId);
    }
    nativeBrowsers.clear();
  }

  return {
    reserve: reserveNativeBrowser,
    release: releaseNativeBrowser,
    handleWillAttach: guests.handleWillAttach,
    handleCreated: guests.handleCreated,
    handleAttached: guests.handleAttached,
    open: openNativeBrowser,
    setShown: setNativeBrowserShown,
    close: closeNativeBrowser,
    reload: reloadNativeBrowser,
    reloadFocused: reloadFocusedNativeBrowser,
    waitForPage: waitForGuest,
    handOver,
    nextLoad: nextNativeBrowserLoad,
    goBack: (browserSessionId, before) =>
      navigateNativeBrowserHistory(browserSessionId, 'back', before),
    goForward: (browserSessionId, before) =>
      navigateNativeBrowserHistory(browserSessionId, 'forward', before),
    setDesignState: page.setDesignState,
    runAgentAction: page.runAgentAction,
    during: (browserSessionId, request, run) =>
      interruptions.during(ensureNativeBrowserEntry(browserSessionId), request, run),
    waitForPaint: page.waitForPaint,
    abandonWork: (browserSessionId) => {
      const entry = nativeBrowsers.get(urls.normalizeNativeBrowserSessionId(browserSessionId));
      const contents = liveContents(entry);
      if (contents) page.abandonOperations(contents);
    },
    watch: (browserSessionId, watching) =>
      preview.watch(urls.normalizeNativeBrowserSessionId(browserSessionId), Boolean(watching)),
    forgetWatchers: preview.forget,
    captureDesignSelection: page.captureDesignSelection,
    passkeyRefused,
    handleCredentialCapture: credentials.handleCapture,
    logins: credentials.logins,
    cookieStore: (profile) => options.session.fromPartition(profiles.partitionOf(profile)).cookies,
    profiles: {
      list: profiles.list,
      keepPages: profiles.keepPages,
      create: profiles.create,
      rename: profiles.rename,
      use: useProfile,
      remove: removeProfile,
    },
    sessionIdForWebContents: guests.sessionIdFor,
    closeAll: closeAllNativeBrowsers,
    resourceCounts: () => {
      const live = [...nativeBrowsers.values()].filter((entry) => liveContents(entry)).length;
      return { live, sessions: nativeBrowsers.size };
    },
  };
}

// Settles as loadURL does, or as soon as the page has arrived and `loaded` says so.
async function loadPage(contents, url) {
  // A load still under way would answer for this one as it is dropped.
  if (contents.isLoadingMainFrame()) await stopLoading(contents);
  return new Promise((resolve, reject) => {
    const onNavigated = () => void loaded(contents).then(resolve);
    contents.once('did-navigate', onNavigated);
    void contents
      .loadURL(url)
      .then(resolve, reject)
      .finally(() => contents.removeListener('did-navigate', onNavigated));
  });
}

function stopLoading(contents) {
  return new Promise((resolve) => {
    function done() {
      contents.removeListener('did-stop-loading', done);
      contents.removeListener('destroyed', done);
      resolve();
    }
    contents.once('did-stop-loading', done);
    contents.once('destroyed', done);
    contents.stop();
  });
}

// Settles once the page has loaded, or has been there to read for a while:
// some never finish loading.
function loaded(contents) {
  return new Promise((resolve) => {
    let timer;
    const onReady = () => {
      timer = setTimeout(done, SLOW_LOAD_MS);
    };
    function done() {
      clearTimeout(timer);
      contents.removeListener('dom-ready', onReady);
      contents.removeListener('did-stop-loading', done);
      contents.removeListener('destroyed', done);
      resolve();
    }
    contents.once('dom-ready', onReady);
    contents.once('did-stop-loading', done);
    contents.once('destroyed', done);
    if (!contents.isLoadingMainFrame()) done();
  });
}

module.exports = { createNativeBrowserManager };
