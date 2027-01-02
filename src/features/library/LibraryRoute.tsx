import { useCallback } from 'react';
import type { ArtifactRecord } from '@droidex/protocol';
import { shallowEqual, useStoreDispatch, useStoreSelector } from '../../hooks/useStore';
import { resolveNewChatCwd, type WorkspaceScope } from '../../lib/workspaces';
import { defaultExecutionModeForCwd } from '../../lib/worktreeStartPreference';
import { stageLibraryArtifactForNextDraft } from './stagedLibraryArtifacts';
import { useProjects } from '../projects/client';
import { LibraryView } from './LibraryView';
export { prewarmLibrarySnapshot } from './libraryClient';

export function LibraryRoute({ workspaceScopes }: { workspaceScopes: readonly WorkspaceScope[] }) {
  const { projects } = useProjects();
  const dispatch = useStoreDispatch();
  const state = useStoreSelector(
    (current) => ({
      activeSession: current.activeAppSessionId
        ? current.sessions[current.activeAppSessionId]
        : null,
      draftChat: current.draftChat,
      libraryVisit: current.libraryVisit,
      models: current.models,
    }),
    shallowEqual,
  );

  const newChatCwd = resolveNewChatCwd(state.activeSession, state.draftChat);

  const handleAddArtifactToChat = useCallback(
    (artifact: ArtifactRecord, content?: string) => {
      stageLibraryArtifactForNextDraft({ artifact, content });
      dispatch({
        type: 'START_CHAT',
        cwd: newChatCwd,
        executionMode: defaultExecutionModeForCwd(newChatCwd),
      });
    },
    [dispatch, newChatCwd],
  );

  const handleOpenSession = useCallback(
    (sessionId: string) => {
      dispatch({ type: 'SET_ACTIVE_SESSION', id: sessionId });
    },
    [dispatch],
  );

  const handleOpenProject = useCallback(
    (projectId: string) => {
      dispatch({ type: 'OPEN_PROJECT', projectId });
    },
    [dispatch],
  );

  return (
    <LibraryView
      key={state.libraryVisit}
      projects={projects}
      workspaceScopes={workspaceScopes}
      defaultProvider={state.activeSession?.provider}
      defaultModelId={
        state.activeSession?.modelId ??
        state.models.find((model) => model.isDefault)?.id ??
        state.models.at(0)?.id
      }
      defaultCwd={newChatCwd || undefined}
      onAddArtifactToChat={handleAddArtifactToChat}
      onOpenSession={handleOpenSession}
      onOpenProject={handleOpenProject}
    />
  );
}
