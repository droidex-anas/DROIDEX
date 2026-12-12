import { useEffect, useSyncExternalStore } from 'react';
import { bridge } from '../lib/bridge';
import { connect, detectEnv, installCli, refreshProviders, updateCli } from '../lib/commands';
import { setApiKey as persistApiKey } from '../lib/desktop';
import {
  getOnboarding,
  noteOnboardingState,
  setOnboarding,
  type OnboardingState,
} from '../lib/onboarding';
import type { EnvironmentReport, InstallChannel } from '@droidex/protocol';

interface RuntimeStatus {
  mode: 'cli_auth';
  droidPath: string;
  apiKeyConfigured: boolean;
}

export interface OnboardingController {
  ready: boolean;
  onboarding: OnboardingState | null;
  env: EnvironmentReport | null;
  runtime: RuntimeStatus | null;
  installLog: string[];
  installing: 'install' | 'update' | null;
  lastResult: { phase: 'install' | 'update'; ok: boolean } | null;
  refreshEnv: () => void;
  install: (channel: InstallChannel) => void;
  update: (channel?: InstallChannel) => void;
  saveApiKey: (key: string) => Promise<void>;
  patch: (p: Partial<OnboardingState>) => Promise<void>;
}

const onboardingStateListeners = new Set<(state: OnboardingState) => void>();
let publishedOnboardingState: OnboardingState | null = null;
let publishedOnboardingRevision = 0;

export function onboardingStateRevision(): number {
  return publishedOnboardingRevision;
}

export function resolveOnboardingRead(
  initialRevision: number,
  state: OnboardingState,
): OnboardingState {
  return initialRevision === publishedOnboardingRevision
    ? state
    : (publishedOnboardingState ?? state);
}

export function publishOnboardingState(state: OnboardingState): void {
  noteOnboardingState(state);
  publishedOnboardingState = state;
  publishedOnboardingRevision += 1;
  for (const listener of onboardingStateListeners) listener(state);
}

export function subscribeOnboardingState(listener: (state: OnboardingState) => void): () => void {
  onboardingStateListeners.add(listener);
  if (publishedOnboardingState) listener(publishedOnboardingState);
  return () => {
    onboardingStateListeners.delete(listener);
  };
}

// Env detection spawns CLI and package-manager probes on the sidecar, so for
// returning users it is deferred past first paint instead of competing with
// the session list and history traffic that paints the app. The onboarding
// wizard needs the report immediately, so first run skips the deferral.
// Returns a cancel function for unmount or coalescing a later schedule.
export function scheduleEnvDetect(
  defer: boolean,
  detect: () => void = detectEnv,
  scheduleIdle: (callback: () => void) => () => void = scheduleOnIdle,
): () => void {
  if (!defer) {
    detect();
    return () => undefined;
  }
  return scheduleIdle(detect);
}

function scheduleOnIdle(callback: () => void): () => void {
  const idleWindow: {
    requestIdleCallback?: (cb: () => void, options?: { timeout: number }) => number;
    cancelIdleCallback?: (handle: number) => void;
  } = window;
  if (typeof idleWindow.requestIdleCallback === 'function') {
    const handle = idleWindow.requestIdleCallback(callback, { timeout: 1500 });
    return () => {
      idleWindow.cancelIdleCallback?.(handle);
    };
  }
  const handle = setTimeout(callback, 300);
  return () => {
    clearTimeout(handle);
  };
}

interface OnboardingControllerState {
  ready: boolean;
  onboarding: OnboardingState | null;
  env: EnvironmentReport | null;
  runtime: RuntimeStatus | null;
  installLog: string[];
  installing: 'install' | 'update' | null;
  lastResult: { phase: 'install' | 'update'; ok: boolean } | null;
}

const initialOnboardingControllerState: OnboardingControllerState = {
  ready: false,
  onboarding: null,
  env: null,
  runtime: null,
  installLog: [],
  installing: null,
  lastResult: null,
};

let controllerState = initialOnboardingControllerState;
const controllerListeners = new Set<() => void>();
let controllerInitialized = false;
let reDetectedForKey = false;
let deferEnvDetect = false;
let onboardingReady = false;
let cancelScheduledEnvDetect: (() => void) | null = null;

function publishControllerState(patch: Partial<OnboardingControllerState>): void {
  controllerState = { ...controllerState, ...patch };
  for (const listener of controllerListeners) listener();
}

function subscribeController(listener: () => void): () => void {
  controllerListeners.add(listener);
  return () => controllerListeners.delete(listener);
}

function controllerSnapshot(): OnboardingControllerState {
  return controllerState;
}

// Coalesces env detects: a later schedule cancels a pending deferred one,
// so boot runs at most one probe pass even when connect's runtime.updated
// lands while a deferred detect is still waiting for idle.
function scheduleControllerDetect(defer: boolean): void {
  cancelScheduledEnvDetect?.();
  cancelScheduledEnvDetect = scheduleEnvDetect(defer);
}

function initializeController(): void {
  if (controllerInitialized) return;
  controllerInitialized = true;

  subscribeOnboardingState((onboarding) => {
    publishControllerState({ onboarding });
  });

  // A detect sent on a dying socket is never answered or replayed. Keep the
  // same deferral choice, but let the replacement sidecar run the probe again.
  bridge.onReconnected(() => {
    // This probe itself refreshes auth state for the replacement runtime.
    reDetectedForKey = true;
    scheduleControllerDetect(deferEnvDetect);
  });

  const initialRevision = onboardingStateRevision();
  void getOnboarding()
    .then((state) => {
      const currentState = resolveOnboardingRead(initialRevision, state);
      publishOnboardingState(currentState);
      publishControllerState({ onboarding: currentState, ready: true });
      onboardingReady = true;
      deferEnvDetect = currentState.completed;
      scheduleControllerDetect(currentState.completed);
    })
    .catch(() => {
      // A failed onboarding read must not skip env detection entirely;
      // ready stays false (the app stays gated) exactly as before.
      scheduleControllerDetect(false);
    });

  bridge.subscribe((ev) => {
    switch (ev.type) {
      case 'runtime.updated':
        publishControllerState({ runtime: ev.status });
        // The sidecar owns the saved key before startup; connect only emits
        // runtime.updated, so re-detect once to refresh auth state instead of
        // leaving the user shown as signed out.
        // Gated on onboarding readiness so a runtime.updated that lands
        // before getOnboarding resolves cannot fire an immediate probe that
        // the mount effect then duplicates with a deferred one.
        if (ev.status.apiKeyConfigured && !reDetectedForKey && onboardingReady) {
          reDetectedForKey = true;
          scheduleControllerDetect(deferEnvDetect);
        }
        break;
      case 'env.report':
        publishControllerState({ env: ev.report });
        break;
      case 'cli.install.progress':
        publishControllerState({
          installing: ev.phase,
          installLog: [...controllerState.installLog.slice(-400), ev.line],
        });
        break;
      case 'cli.install.done':
        publishControllerState({
          installing: null,
          lastResult: { phase: ev.phase, ok: ev.ok },
        });
        break;
    }
  });
}

function refreshEnv(): void {
  detectEnv();
  refreshProviders();
}

function install(channel: InstallChannel): void {
  publishControllerState({ installLog: [], lastResult: null, installing: 'install' });
  // Remember the channel so later CLI updates use the matching updater path.
  void setOnboarding({ installChannel: channel }).then(publishOnboardingState);
  installCli(channel);
}

function update(channel?: InstallChannel): void {
  publishControllerState({ installLog: [], lastResult: null, installing: 'update' });
  updateCli(channel);
}

async function saveApiKey(key: string): Promise<void> {
  await persistApiKey(key.trim());
  connect(key.trim());
  detectEnv();
}

async function patch(p: Partial<OnboardingState>): Promise<void> {
  publishOnboardingState(await setOnboarding(p));
}

export function useOnboarding(): OnboardingController {
  useEffect(() => {
    initializeController();
  }, []);
  const state = useSyncExternalStore(subscribeController, controllerSnapshot, controllerSnapshot);
  return {
    ...state,
    refreshEnv,
    install,
    update,
    saveApiKey,
    patch,
  };
}

// Decides whether the full first-run tour should appear. Only when onboarding
// has never been completed; afterward the app surfaces a slim banner instead.
export function shouldShowOnboarding(
  onboarding: Pick<OnboardingState, 'completed'> | null,
): boolean {
  if (!onboarding) return false;
  return !onboarding.completed;
}

// A hard blocker means the app cannot run agents: no CLI, or not signed in.
export function hasSetupBlocker(env: EnvironmentReport | null): boolean {
  if (!env) return false;
  if (!env.cli.present) return true;
  return !env.auth.loginPresent && !env.auth.apiKeyConfigured;
}
