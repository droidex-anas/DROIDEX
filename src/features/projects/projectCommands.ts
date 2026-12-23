import type { ProjectPlan, ProjectView, ProviderKind } from '@droidex/protocol';
import { requestProject } from './client';

export interface ProjectLeadChoice {
  provider: ProviderKind;
  modelId?: string;
}

// Checking out a large repository for the Project can outlast the usual wait.
export async function createProject(input: {
  name: string;
  goal: string;
  cwd: string;
  lead: ProjectLeadChoice;
}): Promise<ProjectView> {
  const reply = await requestProject(
    'project.result',
    (requestId) => ({ type: 'project.create', requestId, ...input }),
    null,
  );
  if (!reply.project) throw new Error('DROIDEX did not return the new Project.');
  return reply.project;
}

export async function renameProject(projectId: string, name: string): Promise<void> {
  await requestProject('project.result', (requestId) => ({
    type: 'project.rename',
    requestId,
    projectId,
    name,
  }));
}

// A model on the lead's own harness may apply only after the lead's turn, so
// the answer can take as long as that turn.
export async function setProjectLead(projectId: string, lead: ProjectLeadChoice): Promise<void> {
  await requestProject(
    'project.result',
    (requestId) => ({ type: 'project.lead.set', requestId, projectId, lead }),
    null,
  );
}

export async function archiveProject(projectId: string, archived: boolean): Promise<void> {
  await requestProject('project.result', (requestId) => ({
    type: 'project.archive',
    requestId,
    projectId,
    archived,
  }));
}

export async function deleteProject(projectId: string): Promise<void> {
  await requestProject('project.result', (requestId) => ({
    type: 'project.delete',
    requestId,
    projectId,
  }));
}

export async function messageProject(projectId: string, text: string): Promise<void> {
  await requestProject('project.result', (requestId) => ({
    type: 'project.message',
    requestId,
    projectId,
    text,
  }));
}

export async function answerProject(
  projectId: string,
  waitingId: string,
  answer: string,
): Promise<void> {
  await requestProject('project.result', (requestId) => ({
    type: 'project.answer',
    requestId,
    projectId,
    waitingId,
    answer,
  }));
}

export async function readProjectPlan(projectId: string): Promise<ProjectPlan | null> {
  return (
    await requestProject('project.plan.result', (requestId) => ({
      type: 'project.plan.read',
      requestId,
      projectId,
    }))
  ).plan;
}

export function readProjectFile(projectId: string, path: string) {
  return requestProject('project.file.result', (requestId) => ({
    type: 'project.file.read',
    requestId,
    projectId,
    path,
  }));
}
