import {
  REMOTE_DESKTOP_EVENTS,
  REMOTE_DESKTOP_METHODS,
  type RemoteDesktopEvent,
  type RemoteDesktopMethod,
} from '../../packages/remote/src/application';
import type { RemoteInvite, RemoteState } from '../../packages/remote/src/desktop';
import { pairingLink } from '../../packages/remote/src/index';
import type {
  DesktopPowerTierSnapshot,
  DirectoryListing,
  DroidexApi,
  RemoteBrowserControls,
  SharedStorageChange,
  SharedStorageKey,
} from '../../src/lib/desktopContract';
import { setStandingToast } from '../../src/lib/toast';
import { copyImageInBrowser } from './copyImage';
import { forgetDevice } from './deviceStore';
import { pickRemoteDirectory } from './FolderPicker';
import { homeScreen, installHomeScreen } from './homeScreen';
import type { RemoteConnection } from './remoteConnection';
import { pushState, setPush } from './remotePush';

type UploadMethod = 'saveImage' | 'saveAttachment';
type LocalApi = Omit<DroidexApi, RemoteDesktopMethod | RemoteDesktopEvent>;

const laptopOnly = (feature: string) => () =>
  Promise.reject(new Error(`${feature} is only available on your laptop.`));
const noSubscription = () => () => undefined;

// The renderer's keys (laptop projects, chat titles, transcripts) and this client's last handle.
const BROWSER_STORAGE_KEY = /^droid(ex)?[-.]/;
const SHARED_STORAGE_KEYS: SharedStorageKey[] = ['droid-workspaces', 'droid-chat-metadata'];

export function createRemoteBrowserControls(connection: RemoteConnection): RemoteBrowserControls {
  return {
    handle: connection.handle,
    trustedUntil: () => connection.device?.expiresAt ?? 0,
    notifications: () => pushState(connection),
    setNotifications: (enabled) => setPush(connection, enabled),
    homeScreen,
    installHomeScreen,
    copyPairingLink: () =>
      navigator.clipboard.writeText(
        pairingLink(window.location.origin, connection.handle, connection.pin),
      ),
    forget: async () => {
      if (connection.status.kind === 'ready') await setPush(connection, false);
      connection.dispose();
      await forgetDevice(connection.handle);
      for (const key of Object.keys(localStorage))
        if (BROWSER_STORAGE_KEY.test(key)) localStorage.removeItem(key);
      window.location.replace('/');
    },
  };
}

/**
 * The desktop API for the DROIDEX renderer running in a paired browser. The
 * laptop answers every method it allows a browser to call; the rest either
 * runs here or belongs to the laptop's own window.
 */
export function createRemoteDesktopApi(
  connection: RemoteConnection,
  controls: RemoteBrowserControls,
): DroidexApi {
  const forwarded: Record<string, unknown> = {};
  for (const method of REMOTE_DESKTOP_METHODS)
    forwarded[method] = (...args: unknown[]) => connection.call(method, args);
  for (const event of REMOTE_DESKTOP_EVENTS)
    forwarded[event] = (handler: (payload: unknown) => void) => connection.listen(event, handler);

  const local: LocalApi = {
    remoteBrowser: controls,
    openBridgeSocket: (url) => connection.openBridge(new URL(url).search.slice(1)),
    // The bridge URL is only a carrier for its query; the laptop supplies the real port and token.
    bridgeInfo: () => Promise.resolve({ port: 0, token: '' }),
    terminalSubscribe: (id) => connection.openTerminal(id),

    pickDirectory: () =>
      pickRemoteDirectory(
        (path) => connection.call('listDirectories', [path]) as Promise<DirectoryListing>,
      ),
    pickFiles,
    pathForFile: () => '',
    copyImage: (url) => copyImageInBrowser(url),
    saveImageAs: async (url, name) => {
      await download(connection, url, name);
      return { saved: true, filePath: name };
    },
    openExternal: (url) => {
      if (/^(https?:|mailto:)/i.test(url)) window.open(url, '_blank', 'noopener,noreferrer');
      return Promise.resolve();
    },
    // Link cards stay compact here: the laptop does not fetch pages for a paired browser.
    linkPreview: () => Promise.resolve(null),

    // The laptop pushes agent alerts to this browser, so the renderer's own alerts would double them.
    notify: () => Promise.resolve({ shown: false, reason: 'unsupported' }),
    // Only a notification click may read the pending session: the service
    // worker marks it in the URL hash (sw.js), and a plain focus, load or
    // reconnect carries no marker, so a browser that merely happens to be open
    // never consumes a click meant for another device. The chat the click
    // means is only known to the laptop, so the read waits for a ready
    // connection however early the marker arrives.
    onNotificationActivate: (handler) => {
      let armed = false;
      // onStatus does not replay the current state, so a tap that lands on an
      // already-connected page must start from the connection's own status.
      let ready = connection.status.kind === 'ready';
      const stripMarker = () => {
        if (window.location.hash !== '#droidex-activate') return false;
        history.replaceState(null, '', window.location.pathname + window.location.search);
        return true;
      };
      const maybeFire = () => {
        if (!armed || !ready) return;
        armed = false;
        handler();
      };
      const mark = () => {
        if (!stripMarker()) return;
        armed = true;
        maybeFire();
      };
      mark();
      window.addEventListener('hashchange', mark);
      const offStatus = connection.onStatus((status) => {
        ready = status.kind === 'ready';
        maybeFire();
      });
      return () => {
        window.removeEventListener('hashchange', mark);
        offStatus();
      };
    },
    // A disconnected or older laptop has nothing to open yet; a failed read
    // simply leaves the click for the next activation.
    readPendingNotificationSession: () =>
      connection.call('readPendingNotificationSession', []).then(
        (pending) => pending as { appSessionId: string } | null,
        () => null,
      ),
    ackNotificationActivate: (appSessionId) =>
      connection.call('ackNotificationActivate', [appSessionId]).then(() => undefined),

    systemIdleTime: () => Promise.resolve(0),
    powerTier: () => Promise.resolve(powerTier()),
    onPowerTier: (handler) => {
      const listener = () => {
        handler(powerTier());
      };
      document.addEventListener('visibilitychange', listener);
      return () => {
        document.removeEventListener('visibilitychange', listener);
      };
    },
    onMemoryPressure: noSubscription,
    onWindowFocus: noSubscription,

    // A remembered browser approves other new devices; the laptop enforces who may.
    getRemoteState: () => connection.call('getRemoteState', []) as Promise<RemoteState>,
    // The profile follows its owner to the phone; every other setting is the laptop's.
    configureRemote: ({ profile, ...others }) =>
      profile && Object.keys(others).length === 0
        ? (connection.call('editProfile', [profile]) as Promise<RemoteState>)
        : Promise.reject(new Error('Remote setup is only available on your laptop.')),
    setupRemoteAuthenticator: laptopOnly('Remote setup'),
    confirmRemoteAuthenticator: laptopOnly('Remote setup'),
    createRemoteInvite: () => connection.call('createRemoteInvite', []) as Promise<RemoteInvite>,
    decideRemoteRequest: (id, approved) =>
      connection.call('decideRemoteRequest', [id, approved]) as Promise<RemoteState>,
    revokeRemoteDevice: laptopOnly('Managing devices'),
    resetRemotePairing: laptopOnly('Remote setup'),
    remoteQr: laptopOnly('Remote setup'),
    onRemoteState: (handler) =>
      connection.listen('onRemoteState', (state) => {
        handler(state as RemoteState);
      }),
    getPublishedProfile: laptopOnly('Your profile'),
    publishPublicProfile: laptopOnly('Your profile'),
    revokePublicProfile: laptopOnly('Your profile'),

    getAppUpdate: laptopOnly('Updating DROIDEX'),
    onAppUpdate: noSubscription,
    checkAppUpdate: laptopOnly('Updating DROIDEX'),
    downloadAppUpdate: laptopOnly('Updating DROIDEX'),
    restartToUpdate: laptopOnly('Updating DROIDEX'),
    relaunchApp: laptopOnly('Restarting DROIDEX'),
    setAppIcon: (mode) => Promise.resolve(mode),
    setWindowAppearance: (appearance) => Promise.resolve(appearance),
    getHardwareAcceleration: laptopOnly('Hardware acceleration'),
    setHardwareAcceleration: laptopOnly('Hardware acceleration'),
    submitFeedbackReport: laptopOnly('Sending feedback'),
    getAnonymousIdentity: laptopOnly('Your anonymous identity'),
    renewAnonymousIdentity: laptopOnly('Your anonymous identity'),

    nativeBrowserReserve: laptopOnly('The built-in browser'),
    nativeBrowserRelease: () => Promise.resolve(),
    nativeBrowserWorkingSessions: () => Promise.resolve([]),
    nativeBrowserShown: () => Promise.resolve(),
    nativeBrowserWatch: () => Promise.resolve(),
    nativeBrowserGoBack: () => Promise.resolve(false),
    nativeBrowserGoForward: () => Promise.resolve(false),
    nativeBrowserSetDesignState: () => Promise.resolve(),
    nativeBrowserSetShortcuts: () => Promise.resolve(),
    onNativeBrowserShortcut: noSubscription,
    onNativeBrowserDesignEvent: noSubscription,
    onNativeBrowserLoaded: noSubscription,
    onNativeBrowserLoadFailed: noSubscription,
    onNativeBrowserPasskeyRefused: noSubscription,
    onNativeBrowserWorking: noSubscription,
    onNativeBrowserAgentPoint: noSubscription,
    onNativeBrowserAgentTouch: noSubscription,
    onNativeBrowserAgentPress: noSubscription,
    onNativeBrowserFrame: noSubscription,
    onNativeBrowserClosed: noSubscription,

    // Canvas previews are guests of the laptop's window, and its images and
    // exports go through the laptop's own file choosers.
    canvasPreviewUrl: null,
    canvasPreviewBind: () => Promise.resolve(false),
    canvasPreviewTerminate: () => Promise.resolve(false),
    canvasPreviewCapture: () =>
      Promise.resolve({
        ok: false,
        error: {
          code: 'capture_unavailable',
          message: 'Capturing a design is only available on your laptop.',
        },
      }),
    canvasPreviewCancelCapture: () => Promise.resolve(false),
    canvasThumbnailRead: () => Promise.resolve(null),
    canvasImageSave: () =>
      Promise.resolve({
        ok: false,
        code: 'capture_unavailable',
        message: 'Saving a design image is only available on your laptop.',
      }),
    canvasSvgSave: () =>
      Promise.resolve({
        ok: false,
        code: 'capture_unavailable',
        message: 'Saving a design image is only available on your laptop.',
      }),
    canvasPickImage: laptopOnly('Adding Canvas images'),
    canvasDropImage: laptopOnly('Adding Canvas images'),
    canvasPasteSvg: laptopOnly('Pasting SVGs'),
    canvasImportFigma: laptopOnly('Importing from Figma'),
    canvasPickKitImage: laptopOnly('Adding design system images'),
    canvasDropKitImage: laptopOnly('Adding design system images'),
    canvasReadKitImage: laptopOnly('Showing design system images'),
    canvasExportSource: () =>
      Promise.resolve({
        ok: false,
        code: 'storage_failed',
        message: 'Exporting Canvas source is only available on your laptop.',
      }),
    canvasExportSourceCancel: () => Promise.resolve(),
    canvasExportDesignSystem: () =>
      Promise.resolve({
        ok: false,
        code: 'storage_failed',
        message: 'Exporting a design system is only available on your laptop.',
      }),
    canvasCreateDesignSystemApp: () =>
      Promise.resolve({
        ok: false,
        code: 'storage_failed',
        message: 'Making an app from a design system is only available on your laptop.',
      }),
  };
  // The forwarded methods return whatever the laptop's handlers return, which
  // is exactly what the desktop window receives over IPC.
  return {
    ...forwarded,
    ...local,
    ...createUploads(connection),
    ...createSharedStorage(connection),
  } as DroidexApi;
}

// Laptop changes broadcast while this browser was offline never arrive, so the
// laptop's copy is read again on subscribing and on every reconnect. A save waits
// for that read and is dropped when it came from the stale copy, since it holds
// the whole value and would overwrite the laptop's newer one.
function createSharedStorage(
  connection: RemoteConnection,
): Pick<DroidexApi, 'writeSharedStorage' | 'onSharedStorage'> {
  let receive: ((change: SharedStorageChange) => void) | null = null;
  let synced = Promise.resolve(true);
  const sync = () => {
    synced = connection.call('readRendererStorage', [SHARED_STORAGE_KEYS]).then(
      (values) => {
        for (const key of SHARED_STORAGE_KEYS) {
          const value = (values as Partial<Record<SharedStorageKey, string | null>>)[key];
          if (typeof value === 'string') receive?.({ key, value });
        }
        return true;
      },
      () => false,
    );
  };
  return {
    onSharedStorage: (handler) => {
      receive = handler;
      sync();
      const stopListening = connection.listen('onSharedStorage', (payload) => {
        handler(payload as SharedStorageChange);
      });
      const stopWatching = connection.onStatus((status) => {
        if (status.kind === 'ready') sync();
      });
      return () => {
        receive = null;
        stopListening();
        stopWatching();
      };
    },
    writeSharedStorage: async (key, value) => {
      if (!(await synced)) sync();
      if (!(await synced) || localStorage.getItem(key) !== value) return;
      await connection.call('writeSharedStorage', [key, value]);
    },
  };
}

function powerTier(): DesktopPowerTierSnapshot {
  const windowVisible = document.visibilityState === 'visible';
  return { tier: windowVisible ? 'interactive' : 'hidden', windowVisible, onBattery: false };
}

function pickFiles(): Promise<File[]> {
  const input = document.createElement('input');
  input.type = 'file';
  input.multiple = true;
  input.hidden = true;
  // Safari can forget an input that is not on the page before the user has chosen.
  document.body.append(input);
  return new Promise<File[]>((resolve) => {
    input.addEventListener('change', () => {
      resolve([...(input.files ?? [])]);
    });
    input.addEventListener('cancel', () => {
      resolve([]);
    });
    input.click();
  }).finally(() => {
    input.remove();
  });
}

// The laptop drops a browser that sends a packet over 32 MiB, and up to 4 MiB of
// other messages can share one. This leaves room for a file of about 20 MB.
const MAX_UPLOAD_CHARS = 27 * 1024 * 1024;

/**
 * Saves files on the laptop, one at a time so that each has the whole line. A phone
 * often loses its link while the picker or camera is open, so an upload waits for it.
 */
function createUploads(connection: RemoteConnection): Pick<DroidexApi, UploadMethod> {
  let last: Promise<unknown> = Promise.resolve();
  let waiting = 0;
  let notice: number | null = null;
  const upload = async (method: UploadMethod, args: string[]): Promise<string> => {
    if ((args.at(-1)?.length ?? 0) > MAX_UPLOAD_CHARS)
      throw new Error('This file exceeds the size limit for a browser.');
    waiting++;
    notice = setStandingToast(notice, { message: 'Sending to your laptop…', variant: 'loading' });
    const sent = last.then(() => connection.upload(method, args));
    last = sent.catch(() => undefined);
    try {
      return await sent;
    } finally {
      waiting--;
      if (waiting === 0) notice = setStandingToast(notice, null);
    }
  };
  return {
    saveImage: (dataUrl) => upload('saveImage', [dataUrl]),
    saveAttachment: (name, dataUrl) => upload('saveAttachment', [name, dataUrl]),
  };
}

// droidex-img URLs name a file on the laptop, so their bytes come over the tunnel.
async function download(connection: RemoteConnection, url: string, name: string): Promise<void> {
  let blob: Blob;
  if (/^droidex-img:/i.test(url)) {
    const image = (await connection.call('readLocalImage', [url])) as {
      mime: string;
      data: Uint8Array;
    };
    blob = new Blob([new Uint8Array(image.data)], { type: image.mime });
  } else {
    blob = await (await fetch(url)).blob();
  }
  const href = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = href;
  anchor.download = name;
  anchor.click();
  setTimeout(() => {
    URL.revokeObjectURL(href);
  }, 60_000);
}
