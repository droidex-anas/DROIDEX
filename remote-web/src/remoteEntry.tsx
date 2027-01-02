import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import {
  HANDLE_PATTERN,
  isRecord,
  pairingLink,
  readPairingLink,
} from '../../packages/remote/src/index';
import { LAST_HANDLE_KEY, readDevice } from './deviceStore';
import { RemoteApp } from './RemoteApp';
import { RemoteConnection } from './remoteConnection';
import { createRemoteBrowserControls, createRemoteDesktopApi } from './remoteDesktopApi';
import { trackVisibleViewport } from '../../src/lib/visibleViewport';
import { applySystemTheme } from './systemTheme';
import { Welcome } from './Welcome';
import '@fontsource/jetbrains-mono/latin-400.css';
import '@fontsource/jetbrains-mono/latin-500.css';
import '@fontsource/jetbrains-mono/latin-600.css';
import '../../src/index.css';

export async function startRemote(container: HTMLElement, requested: string): Promise<void> {
  applySystemTheme();
  trackVisibleViewport();
  // An invite opened in this same tab only changes the fragment, which does not reload the page.
  window.addEventListener('hashchange', () => {
    if (readPairingLink(window.location.href)?.invite) window.location.reload();
  });
  const root = createRoot(container);
  let handle = HANDLE_PATTERN.test(requested) ? requested : '';
  let pin: string | undefined;
  let invite: string | undefined;
  let error = '';
  try {
    if (!requested) {
      const recent = localStorage.getItem(LAST_HANDLE_KEY);
      if (recent && HANDLE_PATTERN.test(recent)) {
        window.history.replaceState(null, '', `/${recent}`);
        handle = recent;
      }
    }
    if (handle) {
      const link = readPairingLink(window.location.href);
      // The key may stay in the address bar and history, an invite may not.
      if (link?.pin)
        window.history.replaceState(
          null,
          '',
          pairingLink(window.location.origin, handle, link.pin),
        );
      invite = link?.invite;
      pin = link?.pin ?? (await readDevice(handle))?.pin;
    }
  } catch (reason) {
    error = reason instanceof Error ? reason.message : 'Browser storage is unavailable.';
  }
  if (!handle || !pin) {
    root.render(<Welcome handle={handle} error={error} />);
    return;
  }

  const connection = new RemoteConnection(handle, pin, invite);
  preloadApp();
  const controls = createRemoteBrowserControls(connection);
  window.droidex = createRemoteDesktopApi(connection, controls);
  serveLocalImages(connection);
  root.render(
    <StrictMode>
      <RemoteApp connection={connection} controls={controls} />
    </StrictMode>,
  );
}

// Filled in by the build (vite.config.ts); the dev server loads modules one by one.
const APP_FILES: unknown = '__DROIDEX_APP_FILES__';

function preloadApp(): void {
  if (!Array.isArray(APP_FILES)) return;
  for (const href of APP_FILES) {
    const link = document.createElement('link');
    link.rel = 'modulepreload';
    link.href = String(href);
    document.head.append(link);
  }
}

// The service worker answers the renderer's local-image URLs with bytes it asks this page for.
function serveLocalImages(connection: RemoteConnection): void {
  if (!('serviceWorker' in navigator)) return;
  navigator.serviceWorker.addEventListener('message', (event: MessageEvent<unknown>) => {
    const request = event.data;
    const port = event.ports.at(0);
    if (!port || !isRecord(request) || request.type !== 'droidex-local-image') return;
    if (typeof request.src !== 'string') return;
    connection.call('readLocalImage', [request.src]).then(
      (image) => {
        port.postMessage({ ok: true, image });
      },
      () => {
        port.postMessage({ ok: false });
      },
    );
  });
  navigator.serviceWorker.startMessages();
}
