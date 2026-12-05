import type { ProjectService } from './ProjectService.js';

let ready: Promise<ProjectService> | undefined;
let loader: (() => Promise<ProjectService>) | undefined;

/**
 * Projects stay wired outside SessionManager, so the per-session thread tools
 * resolve the one service the sidecar opened instead of holding a reference.
 */
export function registerProjectService(service: Promise<ProjectService>): void {
  ready = service;
  loader = undefined;
}

export function registerProjectServiceLoader(next: () => Promise<ProjectService>): void {
  ready = undefined;
  loader = next;
}

export async function requireProjectService(): Promise<ProjectService> {
  if (!ready) {
    const opening = loader?.();
    if (!opening) throw new Error('Projects are not available in this DROIDEX runtime.');
    ready = opening;
    void opening.catch(() => {
      if (ready === opening) ready = undefined;
    });
  }
  return await ready;
}
