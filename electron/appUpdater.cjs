// A release that keeps failing must not be downloaded again all day.
const MAX_AUTOMATIC_DOWNLOADS = 3;

// Owns the app update from finding a release to restarting into it. The renderer
// only shows this state, so reloading the window never loses a download.
//
// status: idle | available | downloading | preparing | ready | restarting | failed
function createAppUpdater(options) {
  const platform = options.platform || process.platform;
  const fetchText = options.fetchText || defaultFetchText;
  const current = options.app.getVersion();
  const isSupported = options.app.isPackaged && platform === 'darwin';
  const engine =
    options.installMode === 'sparkle'
      ? createSparkleEngine(options, fetchText)
      : createElectronUpdaterEngine(options);
  let state = { status: 'idle', current, version: current };
  let checking = null;
  let restarting = null;
  let automaticDownloads = 0;

  function setState(next) {
    state = { current, version: state.version, ...next };
    options.onState(state);
  }

  function isInProgress() {
    return ['downloading', 'preparing', 'ready', 'restarting'].includes(state.status);
  }

  // Answers 'found', 'current' or 'failed'. Checks asked for together share one
  // answer, so a slow older one cannot take back what a newer one found.
  function check() {
    checking ??= lookForRelease().finally(() => {
      checking = null;
    });
    return checking;
  }

  // A check that fails leaves the state alone: losing the network must not take
  // back a release already found.
  async function lookForRelease() {
    if (!isSupported) return 'current';
    if (isInProgress()) return 'found';
    let latest;
    try {
      latest = await engine.latestVersion();
    } catch (error) {
      options.logError('Could not check for a new version', error);
      return 'failed';
    }
    const isNewer = compareSemverParts(latest, current) > 0;
    if (isInProgress()) return 'found';
    if (!isNewer) setState({ status: 'idle', version: current });
    else if (latest !== state.version) {
      automaticDownloads = 0;
      setState({ status: 'available', version: latest });
    }
    return isNewer ? 'found' : 'current';
  }

  // With automatic updates on, the first the user hears of a release is usually
  // that it is ready.
  async function checkAndDownload() {
    const result = await check();
    if (result === 'found' && canDownload() && automaticDownloads < MAX_AUTOMATIC_DOWNLOADS) {
      automaticDownloads += 1;
      download();
    }
    return result;
  }

  function canDownload() {
    return state.status === 'available' || state.status === 'failed';
  }

  function download() {
    if (!canDownload()) return;
    setState({ status: 'downloading', percent: 0 });
    try {
      engine.download(onProgress);
    } catch (error) {
      onProgress('failed', error.message);
    }
  }

  function onProgress(event, detail) {
    switch (event) {
      // A newer release can be out by the time the download starts.
      case 'found':
        setState({ ...state, version: detail });
        break;
      case 'downloading':
        setState({ status: 'downloading', percent: detail });
        break;
      case 'preparing':
      case 'ready':
        setState({ status: event });
        break;
      case 'failed':
        options.logError('Could not update', new Error(detail));
        setState({ status: 'failed', error: detail });
        break;
      case 'dismissed':
        if (isInProgress()) setState({ status: 'available' });
        break;
    }
  }

  // Pressing again while the question is on its way does not ask it twice.
  function restart() {
    restarting ??= confirmAndInstall().finally(() => {
      restarting = null;
    });
    return restarting;
  }

  // Installing makes the app quit, and the quit saves and stops everything.
  async function confirmAndInstall() {
    if (state.status !== 'ready' || !(await options.confirmRestart())) return;
    setState({ status: 'restarting' });
    try {
      engine.install();
    } catch (error) {
      onProgress('failed', error.message);
    }
  }

  // The menu item answers in a dialog: the sidebar can be closed when it is used.
  async function checkFromMenu() {
    const result = await check();
    const release = `${options.app.getName()} ${state.version}`;
    if (result === 'failed') {
      await options.ask({
        message: 'Could not check for updates',
        detail: 'Check your internet connection and try again.',
      });
    } else if (result === 'current') {
      await options.ask({
        message: `${options.app.getName()} is up to date`,
        detail: `You have the newest version, ${current}.`,
      });
    } else if (state.status === 'ready') {
      const isConfirmed = await options.ask({
        message: `${release} is ready`,
        detail: `Restart ${options.app.getName()} to start using it.`,
        action: 'Restart to Update',
      });
      if (isConfirmed) await restart();
    } else if (isInProgress()) {
      await options.ask({
        message: `${release} is on its way`,
        detail: 'You can follow it at the bottom of the sidebar.',
      });
    } else {
      const isConfirmed = await options.ask({
        message: `${release} is available`,
        detail: `You have ${current}.`,
        action: 'Download',
      });
      if (isConfirmed) download();
    }
  }

  function registerIpc(desktopIpc) {
    desktopIpc.handle('app-update-get', () => state);
    desktopIpc.handle('app-update-check', (shouldDownload) =>
      shouldDownload === true ? checkAndDownload() : check(),
    );
    desktopIpc.handle('app-update-download', download);
    desktopIpc.handle('app-update-restart', restart);
  }

  return {
    registerIpc,
    check,
    checkAndDownload,
    checkFromMenu,
    download,
    restart,
    state: () => state,
  };
}

function createSparkleEngine({ sparkleFeedUrl, sparkleUpdater }, fetchText) {
  return {
    // Only a hint that a release exists. Sparkle reads the feed again and checks
    // its signature before it downloads anything.
    latestVersion: async () => parseSparkleVersion(await fetchText(sparkleFeedUrl)),
    download: (onProgress) => sparkleUpdater().download(onProgress),
    install: () => sparkleUpdater().install(),
  };
}

function createElectronUpdaterEngine({ loadAutoUpdater }) {
  let updater = null;
  let reportProgress = null;

  // electron-updater is a large cold require, and Sparkle and dev builds never
  // use it.
  function load() {
    if (updater) return updater;
    updater = loadAutoUpdater();
    updater.autoDownload = false;
    updater.autoInstallOnAppQuit = true;
    updater.allowDowngrade = false;
    updater.allowPrerelease = false;
    updater.on('download-progress', ({ percent }) =>
      reportProgress('downloading', Math.floor(percent)),
    );
    return updater;
  }

  return {
    latestVersion: async () => (await load().checkForUpdates()).updateInfo.version,
    download: (onProgress) => {
      reportProgress = onProgress;
      load()
        .downloadUpdate()
        .then(
          () => onProgress('ready'),
          (error) => onProgress('failed', error.message),
        );
    },
    install: () => {
      load().once('error', (error) => reportProgress('failed', error.message));
      load().quitAndInstall(false, true);
    },
  };
}

async function defaultFetchText(url) {
  if (!url) throw new Error('Sparkle feed URL is missing.');
  const response = await fetch(url, { signal: AbortSignal.timeout(10_000) });
  if (!response.ok) throw new Error(`Sparkle appcast returned HTTP ${response.status}.`);
  return readBoundedText(response);
}

async function readBoundedText(response, maxBytes = 256 * 1024) {
  if (!response.body) return '';
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let byteLength = 0;
  let text = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return text + decoder.decode();
    byteLength += value.byteLength;
    if (byteLength > maxBytes) {
      await reader.cancel();
      throw new Error('Sparkle appcast exceeds the size limit.');
    }
    text += decoder.decode(value, { stream: true });
  }
}

function parseSparkleVersion(appcast) {
  const version = String(appcast).match(
    /<sparkle:shortVersionString>\s*([^<]+?)\s*<\/sparkle:shortVersionString>/,
  )?.[1];
  if (!version || version.length > 64 || !/^\d+\.\d+\.\d+$/.test(version)) {
    throw new Error('Sparkle appcast has no valid release version.');
  }
  return version;
}

function compareSemverParts(a, b) {
  const left = String(a).match(/\d+/g)?.map(Number) ?? [];
  const right = String(b).match(/\d+/g)?.map(Number) ?? [];
  for (let index = 0; index < Math.max(left.length, right.length); index += 1) {
    const difference = (left[index] ?? 0) - (right[index] ?? 0);
    if (difference) return difference;
  }
  return 0;
}

module.exports = { createAppUpdater, compareSemverParts, parseSparkleVersion, readBoundedText };
