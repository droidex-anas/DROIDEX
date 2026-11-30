import { useSyncExternalStore } from 'react';

/* The threads a project has open as tabs above its chats. Kept outside the
   chat view because switching between a project's chats replaces that view. */

const NO_TABS: readonly string[] = [];
const openByProject = new Map<string, readonly string[]>();
const listeners = new Set<() => void>();

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function setOpenTabs(projectId: string, appSessionIds: readonly string[]): void {
  openByProject.set(projectId, appSessionIds);
  for (const listener of listeners) listener();
}

function openTabs(projectId: string): readonly string[] {
  return openByProject.get(projectId) ?? NO_TABS;
}

export function useOpenThreadTabs(projectId: string): readonly string[] {
  const read = () => openTabs(projectId);
  return useSyncExternalStore(subscribe, read, read);
}

export function openThreadTab(projectId: string, appSessionId: string): void {
  const open = openTabs(projectId);
  if (!open.includes(appSessionId)) setOpenTabs(projectId, [...open, appSessionId]);
}

export function closeThreadTab(projectId: string, appSessionId: string): void {
  const open = openTabs(projectId);
  if (open.includes(appSessionId))
    setOpenTabs(
      projectId,
      open.filter((id) => id !== appSessionId),
    );
}
