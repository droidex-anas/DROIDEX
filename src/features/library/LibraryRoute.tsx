import { useCallback } from 'react';
import type { ArtifactRecord } from '@droidex/protocol';
import { shallowEqual, useStoreDispatch, useStoreSelector } from '../../hooks/useStore';
import { resolveNewChatCwd, type WorkspaceScope } from '../../lib/workspaces';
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
      libraryRequest: current.libraryRequest,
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
        executionMode: newChatCwd ? 'worktree' : 'local',
      });
    },
    [dispatch, newChatCwd],
  );

  const handleOpenSession = useCallback(
    (sessionId: string) => {
      dispatch({ type: 'SET_ACTIVE_SESSION', id: sessionId });
      dispatch({ type: 'SELECT_CHILD', selection: null });
    },
    [dispatch],
  );

  const handleInitialRequestHandled = useCallback(() => {
    dispatch({ type: 'LIBRARY_REQUEST_HANDLED' });
  }, [dispatch]);

  return (
    <LibraryView
      projects={projects}
      workspaceScopes={workspaceScopes}
      defaultProvider={state.activeSession?.provider}
      defaultModelId={
        state.activeSession?.modelId ??
        state.models.find((model) => model.isDefault)?.id ??
        state.models.at(0)?.id
      }
      defaultCwd={newChatCwd || undefined}
      initialTab={state.libraryRequest?.tab ?? null}
      initialArtifactId={state.libraryRequest?.artifactId ?? null}
      openImportOnMount={state.libraryRequest?.openImport ?? false}
      resetOpenArtifact={state.libraryRequest?.reset ?? false}
      onInitialRequestHandled={handleInitialRequestHandled}
      onAddArtifactToChat={handleAddArtifactToChat}
      onOpenSession={handleOpenSession}
    />
  );
}
