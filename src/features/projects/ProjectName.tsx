import { useProject } from './client';

/** A Project's name as the sidecar last published it. */
export function ProjectName({ projectId }: { projectId: string }) {
  return useProject(projectId)?.name ?? 'Project';
}
