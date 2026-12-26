import { isDesktop } from './desktop';

export interface OnboardingState {
  completed: boolean;
  version: number;
  defaultEditor?: string;
  installChannel?: 'script' | 'brew' | 'npm';
  cliAutoUpdate?: boolean;
  harnessCliAutoUpdate?: boolean;
  appAutoUpdate?: boolean;
}

function bridge(): NonNullable<Window['droidex']> {
  const api = window.droidex;
  if (!api) throw new Error('droidex bridge unavailable');
  return api;
}

export async function getOnboarding(): Promise<OnboardingState> {
  if (!isDesktop()) return { completed: true, version: 1 };
  return bridge().getOnboarding();
}

export async function setOnboarding(patch: Partial<OnboardingState>): Promise<OnboardingState> {
  if (!isDesktop()) return { completed: true, version: 1, ...patch };
  return bridge().setOnboarding(patch);
}

export async function getAppVersion(): Promise<string> {
  if (!isDesktop()) return '0.0.0';
  return bridge().appVersion();
}

export async function relaunchApp(): Promise<void> {
  if (!isDesktop()) return;
  await bridge().relaunchApp();
}

export async function openExternal(url: string): Promise<void> {
  if (!isDesktop()) {
    window.open(url, '_blank', 'noopener');
    return;
  }
  await bridge().openExternal(url);
}
