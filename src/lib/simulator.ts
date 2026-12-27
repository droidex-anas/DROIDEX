import { useEffect, useState, useSyncExternalStore } from 'react';
import type { SimulatorBody, SimulatorState } from '@droidex/protocol';
import { desktopApi, isRemoteClient } from './desktop';
import type { SimulatorApi } from './desktopContract';

/** The Mac's simulators, or undefined in a paired browser. */
export function simulatorApi(): SimulatorApi | undefined {
  return isRemoteClient() ? undefined : desktopApi()?.simulator;
}

// Main owns each chat's simulator and says when it changes; this is its latest word.
const states = new Map<string, SimulatorState>();
const listeners = new Set<(state: SimulatorState) => void>();
let stopListening: (() => void) | undefined;

function receive(state: SimulatorState): void {
  states.set(state.appSessionId, state);
  for (const listener of listeners) listener(state);
}

export function onSimulatorState(listener: (state: SimulatorState) => void): () => void {
  stopListening ??= simulatorApi()?.onState(receive);
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size > 0) return;
    stopListening?.();
    stopListening = undefined;
  };
}

export function chatsWithSimulator(): string[] {
  return [...states.values()].filter(({ device }) => device).map((state) => state.appSessionId);
}

/** One chat's simulator, or undefined until main has said what it is. */
export function useSimulatorState(appSessionId: string): SimulatorState | undefined {
  useEffect(() => {
    let isCurrent = true;
    void simulatorApi()
      ?.state(appSessionId)
      .then((state) => {
        // A change that came while this was asked is newer than the answer.
        if (isCurrent && !states.has(appSessionId)) receive(state);
      });
    return () => {
      isCurrent = false;
    };
  }, [appSessionId]);
  return useSyncExternalStore(onSimulatorState, () => states.get(appSessionId));
}

/** What the device looks like, one for each screen it has. Null until that is known. */
export function useSimulatorBodies(udid: string): SimulatorBody[] | null {
  const [bodies, setBodies] = useState<SimulatorBody[] | null>(null);
  useEffect(() => {
    let isCurrent = true;
    void simulatorApi()
      ?.bodies(udid)
      .catch((error: unknown) => {
        // The screen is as useful without its device around it.
        console.error('The simulator’s frame could not be read from Xcode.', error);
        return [];
      })
      .then((found) => {
        if (isCurrent) setBodies(found);
      });
    return () => {
      isCurrent = false;
    };
  }, [udid]);
  return bodies;
}

/** Whether an iOS app in the folder could run on this Mac's simulators. */
export function useIosProject(folder: string | undefined): boolean {
  const [found, setFound] = useState<string | null>(null);
  useEffect(() => {
    const api = simulatorApi();
    if (!api || !folder) return;
    let isCurrent = true;
    void api
      .hasProject(folder)
      // Asking Xcode takes a second or two, which other projects are spared.
      .then((hasProject) => (hasProject && isCurrent ? api.support() : undefined))
      .then((support) => {
        if (isCurrent && support?.ok) setFound(folder);
      });
    return () => {
      isCurrent = false;
    };
  }, [folder]);
  return found !== null && found === folder;
}

// The chats whose pane shows a live simulator, whose picture goes along with
// each prompt, and those whose next prompt goes without it.
const shown = new Set<string>();
const leftOut = new Set<string>();
const sharingListeners = new Set<() => void>();

function sharingChanged(): void {
  for (const listener of sharingListeners) listener();
}

function onSharingChange(listener: () => void): () => void {
  sharingListeners.add(listener);
  return () => {
    sharingListeners.delete(listener);
  };
}

export function setSimulatorShown(appSessionId: string, isShown: boolean): void {
  simulatorApi()?.setShown(appSessionId, isShown);
  if (isShown) shown.add(appSessionId);
  else shown.delete(appSessionId);
  sharingChanged();
}

export function leaveSimulatorOut(appSessionId: string): void {
  leftOut.add(appSessionId);
  sharingChanged();
}

/**
 * Whether the prompt being sent goes without the picture; the next one takes it along
 * again. A paired browser shows no simulator, so nothing goes along unseen.
 */
export function takeSimulatorLeftOut(appSessionId: string): boolean {
  const isLeftOut = leftOut.delete(appSessionId);
  if (isLeftOut) sharingChanged();
  return isLeftOut || isRemoteClient();
}

/** Whether the chat's pane is showing its simulator live. */
export function useSimulatorShown(appSessionId: string): boolean {
  return useSyncExternalStore(onSharingChange, () => shown.has(appSessionId));
}

/** Whether the chat's next prompt takes a picture of its simulator along. */
export function useSimulatorShared(appSessionId: string): boolean {
  return useSyncExternalStore(
    onSharingChange,
    () => shown.has(appSessionId) && !leftOut.has(appSessionId),
  );
}
