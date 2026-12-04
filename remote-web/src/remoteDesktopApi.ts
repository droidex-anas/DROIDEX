import {
  REMOTE_DESKTOP_EVENTS,
  REMOTE_DESKTOP_METHODS,
  type RemoteDesktopEvent,
  type RemoteDesktopMethod,
} from '../../packages/remote/src/application';
import type {
  DesktopPowerTierSnapshot,
  DirectoryListing,
  DroidexApi,
  RemoteBrowserControls,
  SharedStorageChange,
  SharedStorageKey,
} from '../../src/lib/desktopContract';
import { forgetDevice } from './deviceStore';
import { pickRemoteDirectory } from './FolderPicker';
import type { RemoteConnection } from './remoteConnection';
import { pushState, setPush } from './remotePush';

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
    pickFiles: () => pickFiles(connection),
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

    // The laptop pushes agent alerts to this browser, so the renderer's own alerts would double them.
    notify: () => Promise.resolve({ shown: false, reason: 'unsupported' }),
    onNotificationActivate: noSubscription,
    readPendingNotificationSession: () => Promise.resolve(null),
    ackNotificationActivate: () => Promise.resolve({ ok: true }),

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

    getRemoteState: laptopOnly('Remote setup'),
    configureRemote: laptopOnly('Remote setup'),
    setupRemoteAuthenticator: laptopOnly('Remote setup'),
    confirmRemoteAuthenticator: laptopOnly('Remote setup'),
    decideRemoteRequest: laptopOnly('Approving devices'),
    revokeRemoteDevice: laptopOnly('Managing devices'),
    resetRemotePairing: laptopOnly('Remote setup'),
    remoteQr: laptopOnly('Remote setup'),
    onRemoteState: noSubscription,
    getPublishedProfile: laptopOnly('Your profile'),
    publishPublicProfile: laptopOnly('Your profile'),
    revokePublicProfile: laptopOnly('Your profile'),
    getProfileUsage: laptopOnly('Your profile'),

    checkAppUpdate: laptopOnly('Updating DROIDEX'),
    downloadAppUpdate: laptopOnly('Updating DROIDEX'),
    relaunchApp: laptopOnly('Restarting DROIDEX'),
    setAppIcon: (mode) => Promise.resolve(mode),
    getHardwareAcceleration: laptopOnly('Hardware acceleration'),
    setHardwareAcceleration: laptopOnly('Hardware acceleration'),
    submitFeedbackReport: laptopOnly('Sending feedback'),
    usageAnalyticsBootstrap: laptopOnly('Usage analytics'),
    usageAnalyticsFirstLaunchReported: laptopOnly('Usage analytics'),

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
    onNativeBrowserWorking: noSubscription,
    onNativeBrowserAgentPoint: noSubscription,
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
  };
  // The forwarded methods return whatever the laptop's handlers return, which
  // is exactly what the desktop window receives over IPC.
  return { ...forwarded, ...local, ...createSharedStorage(connection) } as DroidexApi;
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

function pickFiles(connection: RemoteConnection): Promise<string[]> {
  const input = document.createElement('input');
  input.type = 'file';
  input.multiple = true;
  return new Promise<FileList | null>((resolve) => {
    input.addEventListener('change', () => {
      resolve(input.files);
    });
    input.addEventListener('cancel', () => {
      resolve(null);
    });
    input.click();
  }).then((files) =>
    Promise.all(
      [...(files ?? [])].map(async (file) =>
        String(await connection.call('saveAttachment', [file.name, await dataUrl(file)])),
      ),
    ),
  );
}

function dataUrl(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') resolve(reader.result);
      else reject(new Error('Unable to read this file.'));
    };
    reader.onerror = () => {
      reject(new Error('Unable to read this file.'));
    };
    reader.readAsDataURL(file);
  });
}

const MAX_REMOTE_COPY_BYTES = 8 * 1024 * 1024;

async function copyImageInBrowser(url: string): Promise<void> {
  if (
    typeof navigator.clipboard.write !== 'function' ||
    typeof ClipboardItem === 'undefined' ||
    typeof createImageBitmap !== 'function'
  ) {
    throw new Error(
      'This browser cannot copy images. Update the browser or copy it on your laptop.',
    );
  }
  const response = await fetch(url);
  if (!response.ok) throw new Error('The image could not be read for copying.');
  const source = await boundedResponseBlob(response, MAX_REMOTE_COPY_BYTES);
  assertBrowserImageDimensions(await source.arrayBuffer(), source.type);
  let png = source;
  if (source.type !== 'image/png') {
    const bitmap = await createImageBitmap(source);
    try {
      assertPixelBounds(bitmap.width, bitmap.height);
      const canvas = document.createElement('canvas');
      canvas.width = bitmap.width;
      canvas.height = bitmap.height;
      const context = canvas.getContext('2d');
      if (!context) throw new Error('This browser cannot prepare images for copying.');
      context.drawImage(bitmap, 0, 0);
      png = await new Promise<Blob>((resolve, reject) => {
        canvas.toBlob((blob) => {
          if (blob) resolve(blob);
          else reject(new Error('This image could not be converted for copying.'));
        }, 'image/png');
      });
    } finally {
      bitmap.close();
    }
  }
  await navigator.clipboard.write([new ClipboardItem({ 'image/png': png })]);
}

async function boundedResponseBlob(response: Response, maxBytes: number): Promise<Blob> {
  const declared = Number(response.headers.get('content-length') ?? '');
  if (Number.isFinite(declared) && declared > maxBytes) throw remoteCopySizeError();
  const reader = response.body?.getReader();
  if (!reader) {
    const blob = await response.blob();
    if (blob.size > maxBytes) throw remoteCopySizeError();
    return blob;
  }
  const chunks: BlobPart[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) throw remoteCopySizeError();
      const chunk = new Uint8Array(value.byteLength);
      chunk.set(value);
      chunks.push(chunk);
    }
  } catch (error) {
    await reader.cancel().catch(() => undefined);
    throw error;
  }
  return new Blob(chunks, { type: response.headers.get('content-type') ?? '' });
}

function remoteCopySizeError(): Error {
  return new Error('Images over 8 MiB cannot be copied in Remote yet. Copy it on your laptop.');
}

const MAX_COPY_DIMENSION = 8192;
const MAX_COPY_PIXELS = 40_000_000;

function assertPixelBounds(width: number, height: number): void {
  if (
    width < 1 ||
    height < 1 ||
    width > MAX_COPY_DIMENSION ||
    height > MAX_COPY_DIMENSION ||
    width * height > MAX_COPY_PIXELS
  )
    throw new Error('This image is too large to copy safely in Remote.');
}

function assertBrowserImageDimensions(buffer: ArrayBuffer, mime: string): void {
  const dimensions = browserImageDimensions(new DataView(buffer), mime, buffer.byteLength);
  if (!dimensions) throw new Error('This image format cannot be copied safely in Remote.');
  assertPixelBounds(dimensions.width, dimensions.height);
}

function browserImageDimensions(
  view: DataView,
  mime: string,
  byteLength: number,
): { width: number; height: number } | null {
  if (mime === 'image/png' && byteLength >= 24)
    return { width: view.getUint32(16), height: view.getUint32(20) };
  if (mime === 'image/gif' && byteLength >= 10)
    return { width: view.getUint16(6, true), height: view.getUint16(8, true) };
  if (mime === 'image/bmp' && byteLength >= 26)
    return { width: Math.abs(view.getInt32(18, true)), height: Math.abs(view.getInt32(22, true)) };
  if (mime === 'image/jpeg') return jpegDimensions(view);
  if (mime === 'image/webp') return webpDimensions(view, byteLength);
  return null;
}

function jpegDimensions(view: DataView): { width: number; height: number } | null {
  let offset = 2;
  while (offset + 4 <= view.byteLength) {
    if (view.getUint8(offset) !== 0xff) return null;
    while (view.getUint8(offset) === 0xff) offset += 1;
    const marker = view.getUint8(offset);
    offset += 1;
    if (marker === 0xda || marker === 0xd9) return null;
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    const length = view.getUint16(offset);
    if (length < 2 || offset + length > view.byteLength) return null;
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker))
      return { width: view.getUint16(offset + 5), height: view.getUint16(offset + 3) };
    offset += length;
  }
  return null;
}

function webpDimensions(
  view: DataView,
  byteLength: number,
): { width: number; height: number } | null {
  if (byteLength < 12) return null;
  const end = view.getUint32(4, true) + 8;
  if (end > byteLength) return null;
  let offset = 12;
  while (offset + 8 <= end) {
    const chunk = String.fromCharCode(
      view.getUint8(offset),
      view.getUint8(offset + 1),
      view.getUint8(offset + 2),
      view.getUint8(offset + 3),
    );
    const length = view.getUint32(offset + 4, true);
    const body = offset + 8;
    if (body + length > end) return null;
    if (chunk === 'VP8X' && length >= 10)
      return {
        width:
          view.getUint8(body + 4) +
          (view.getUint8(body + 5) << 8) +
          (view.getUint8(body + 6) << 16) +
          1,
        height:
          view.getUint8(body + 7) +
          (view.getUint8(body + 8) << 8) +
          (view.getUint8(body + 9) << 16) +
          1,
      };
    if (chunk === 'VP8L' && length >= 5 && view.getUint8(body) === 0x2f) {
      const dimensions = view.getUint32(body + 1, true);
      return { width: (dimensions & 0x3fff) + 1, height: ((dimensions >>> 14) & 0x3fff) + 1 };
    }
    if (chunk === 'VP8 ' && length >= 10)
      return {
        width: view.getUint16(body + 6, true) & 0x3fff,
        height: view.getUint16(body + 8, true) & 0x3fff,
      };
    offset = body + length + (length % 2);
  }
  return null;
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
