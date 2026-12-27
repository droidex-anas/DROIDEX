import type { ProjectView } from '@droidex/protocol';
import { isPathInside } from '../../lib/pathComparison';
import { projectChatIds } from './projectActivity';

/** The project a chat belongs to: the one that started it, or the one whose folder it works in. */
export function projectOfChat(
  projects: readonly ProjectView[],
  appSessionId: string | null,
  cwd: string | null,
): ProjectView | undefined {
  const byChat =
    appSessionId &&
    projects.find(
      (project) =>
        projectChatIds(project).includes(appSessionId) ||
        project.earlierLeads?.some((lead) => lead.appSessionId === appSessionId),
    );
  if (byChat) return byChat;
  return projects.find(
    (project) => isPathInside(project.cwd, cwd) || isPathInside(project.folder, cwd),
  );
}
