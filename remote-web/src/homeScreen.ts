import type { RemoteHomeScreen } from '../../src/lib/desktopContract';

// Chrome's install prompt, which it offers once per page load.
interface InstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

let installPrompt: InstallPromptEvent | null = null;

/** Keeps Chrome's install prompt for Settings → Connections; it fires soon after load. */
export function captureInstallPrompt(): void {
  window.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault();
    installPrompt = event as InstallPromptEvent;
  });
  window.addEventListener('appinstalled', () => {
    installPrompt = null;
  });
}

export const isStandalone = () =>
  window.matchMedia('(display-mode: standalone)').matches ||
  ('standalone' in navigator && navigator.standalone === true);

export const isAppleMobile = () => /iPhone|iPad/.test(navigator.userAgent);

export function homeScreen(): RemoteHomeScreen {
  if (isStandalone()) return 'installed';
  if (installPrompt) return 'prompt';
  return isAppleMobile() ? 'share-sheet' : 'unavailable';
}

export async function installHomeScreen(): Promise<RemoteHomeScreen> {
  const prompt = installPrompt;
  if (!prompt) return homeScreen();
  installPrompt = null;
  await prompt.prompt();
  return (await prompt.userChoice).outcome === 'accepted' ? 'installed' : homeScreen();
}
