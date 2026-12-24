import type { ArtifactKind, ArtifactProjectSummary, ProjectView } from '@droidex/protocol';

/** The search filter for files that belong to no project, and the id of their folder. */
export const NO_PROJECT = '__unassigned__';

const FOLDER_COLORS = ['amber', 'green', 'violet', 'crimson', 'teal', 'blue'] as const;

export interface ProjectFolder {
  id: string;
  name: string;
  count: number;
  kinds: Partial<Record<ArtifactKind, number>>;
  updatedAt: number;
  cover?: { artifactId: string; version: number };
  /** A CSS colour the folder is tinted with. */
  color: string;
}

/**
 * The Library's folders, the most recently updated first and the files of no
 * project last. Colours follow the order projects were first saved in, so a
 * folder keeps its colour as others move ahead of it.
 */
export function projectFolders(
  summaries: readonly ArtifactProjectSummary[],
  projects: readonly ProjectView[],
): ProjectFolder[] {
  const names = new Map(projects.map((project) => [project.id, project.name]));
  const colors = new Map(
    summaries
      .flatMap(({ projectId, createdAt }) => (projectId ? [{ projectId, createdAt }] : []))
      .sort((a, b) => a.createdAt - b.createdAt || a.projectId.localeCompare(b.projectId))
      .map(({ projectId }, rank) => [projectId, FOLDER_COLORS[rank % FOLDER_COLORS.length]]),
  );
  return summaries
    .map(({ projectId, projectTitle, count, kinds, updatedAt, cover }) => ({
      id: projectId ?? NO_PROJECT,
      name: projectId
        ? (names.get(projectId) ?? projectTitle ?? 'Untitled project')
        : 'Not in a project',
      count,
      kinds,
      updatedAt,
      cover,
      color: projectId
        ? `var(--presence-${colors.get(projectId) ?? FOLDER_COLORS[0]})`
        : 'var(--text-quiet)',
    }))
    .sort(
      (a, b) =>
        Number(a.id === NO_PROJECT) - Number(b.id === NO_PROJECT) || b.updatedAt - a.updatedAt,
    );
}

export function fileCount(count: number): string {
  return `${count.toLocaleString()} ${count === 1 ? 'file' : 'files'}`;
}
