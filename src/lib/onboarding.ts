import type { InstallChannel, ProviderKind } from '@droidex/protocol';
import { isDesktop } from './desktop';

export interface OnboardingState {
  completed: boolean;
  version: number;
  defaultEditor?: string;
  installChannel?: InstallChannel;
  cliAutoUpdate?: boolean;
  harnessCliAutoUpdate?: boolean;
  appAutoUpdate?: boolean;
  /** Absent on profiles set up before agent choices were persisted: do not filter those. */
  enabledAgents?: ProviderKind[];
}

let currentOnboardingState: OnboardingState | null = null;
const enabledAgentListeners = new Set<() => void>();

export function noteOnboardingState(state: OnboardingState): void {
  const changed = currentOnboardingState?.enabledAgents !== state.enabledAgents;
  currentOnboardingState = state;
  if (changed) {
    for (const listener of enabledAgentListeners) listener();
  }
}

export function onboardingEnabledAgents(): ProviderKind[] | undefined {
  return currentOnboardingState?.enabledAgents;
}

export function subscribeEnabledAgents(listener: () => void): () => void {
  enabledAgentListeners.add(listener);
  return () => {
    enabledAgentListeners.delete(listener);
  };
}

export interface AppUpdateInfo {
  current: string;
  latest: string;
  updateAvailable: boolean;
  arch: string;
  platform: string;
  installMode: 'automatic' | 'sparkle';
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

export interface AppUpdateCheckOptions {
  interactive: boolean;
  automaticChecks: boolean;
  configureAutomaticChecks?: boolean;
}

export async function checkAppUpdate(
  options: AppUpdateCheckOptions,
): Promise<AppUpdateInfo | null> {
  if (!isDesktop()) return null;
  try {
    return await bridge().checkAppUpdate(options);
  } catch {
    return null;
  }
}

export interface AppUpdateResult {
  status: 'downloaded' | 'presented';
}

export async function downloadAppUpdate(): Promise<AppUpdateResult | null> {
  if (!isDesktop()) return null;
  return bridge().downloadAppUpdate();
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
