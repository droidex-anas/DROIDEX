import type { Dispatch } from 'react';
import type { Action } from '../../hooks/useStore';
import { toast } from '../../lib/toast';
import { readProjects } from '../projects/client';
import { projectOfChat } from '../projects/projectOfChat';
import { openDocTab } from './docTab';
import { createLibraryArtifact } from './libraryClient';

const creatingBeside = new Set<string>();

/** Starts a blank Library doc in a tab beside a chat, filed in the chat's project. */
export async function openNewDoc(
  dispatch: Dispatch<Action>,
  appSessionId: string,
  cwd: string,
): Promise<void> {
  // A double click asks for one doc, not two.
  if (creatingBeside.has(appSessionId)) return;
  creatingBeside.add(appSessionId);
  try {
    const project = projectOfChat(readProjects().projects, appSessionId, cwd);
    const doc = await createLibraryArtifact({
      title: 'Untitled',
      kind: 'doc',
      content: '',
      ...(project && { projectId: project.id, projectTitle: project.name }),
    });
    dispatch(openDocTab(appSessionId, doc));
  } catch (cause) {
    toast.error(cause instanceof Error ? cause.message : 'Could not create the doc.');
  } finally {
    creatingBeside.delete(appSessionId);
  }
}
