import type { PermissionRequest, ProjectView } from '@droidex/protocol';
import type { AppState } from '../../hooks/useStore';

/** Each worker's first permission request, by task. */
export function workerPermissions(
  state: Pick<AppState, 'pendingPermissions'>,
  project: ProjectView,
): Record<string, PermissionRequest> {
  const found: Record<string, PermissionRequest> = {};
  for (const task of project.tasks) {
    const id = task.workerAppSessionId;
    const request =
      id && Object.hasOwn(state.pendingPermissions, id)
        ? state.pendingPermissions[id]?.[0]
        : undefined;
    if (request) found[task.id] = request;
  }
  return found;
}

/** A request only the user may answer waits once, as the gate that holds it. */
export function gatedRequests(project: ProjectView): Set<string | undefined> {
  return new Set(project.waiting.map((item) => item.requestId));
}
