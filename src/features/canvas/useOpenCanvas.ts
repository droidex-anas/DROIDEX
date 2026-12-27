// The two ways into a canvas, shared by the Design home grid and the canvas
// menu (spec §4).
//
// `openCanvas` shows an existing canvas through a chat already attached to it.
// `startCanvasChat` drafts a fresh chat for a canvas: its first message creates
// the session with its canvas intent; `CanvasChatBootstrap` opens the attached pane.

import { useCallback } from 'react';
import { findSession } from '../../lib/commands';
import { toast } from '../../lib/toast';
import { useStoreApi, useStoreDispatch } from '../../hooks/useStore';
import { livePage, pageShowsChat, tabPage } from '../tabs/tabStrip';
import { useOpenCanvasPane } from './openCanvasPane';
import { recentAttachedChat } from './canvasChats';
import type { CanvasSummary, SessionSummary } from '@droidex/protocol';

// Whatever is opened while a canvas's chat is being looked up takes its place.
let latestOpening = 0;

export function useOpenCanvas(): {
  /** Opens this canvas in its latest chat, starting one when none of its chats is left. */
  openCanvas: (summary: CanvasSummary, isWanted?: () => boolean) => Promise<void>;
  /** Shows `canvasId` through one of the chats already attached to it. */
  showCanvasInChat: (appSessionId: string, canvasId: string) => void;
  /** Drafts a chat for `canvasId`, or for a canvas minted on its first send. */
  startCanvasChat: (canvasId: string | null) => void;
} {
  const dispatch = useStoreDispatch();
  const store = useStoreApi();
  const openPane = useOpenCanvasPane();

  // A design chat is folder-less: designing needs no repository, and a new
  // worktree is a side effect nobody asked for by pressing New canvas.
  const startCanvasChat = useCallback(
    (canvasId: string | null) => {
      latestOpening += 1;
      dispatch({ type: 'START_CHAT', cwd: '', executionMode: 'local', canvas: { canvasId } });
    },
    [dispatch],
  );

  // Selecting the chat is only half of it: the board has to be opened on that
  // same chat's pane, or the user lands on whatever tool it last showed.
  const showCanvasInChat = useCallback(
    (appSessionId: string, canvasId: string) => {
      latestOpening += 1;
      dispatch({ type: 'MARK_DESIGN_CHAT', appSessionId });
      dispatch({ type: 'SET_ACTIVE_SESSION', id: appSessionId });
      openPane({ appSessionId, canvasId });
    },
    [dispatch, openPane],
  );

  const openCanvas = useCallback(
    async (summary: CanvasSummary, isWanted: () => boolean = () => true) => {
      const opening = ++latestOpening;
      // A canvas already open in a tab is shown there, through the chat that tab has.
      const state = store.getState();
      const live = livePage(state);
      const open = summary.attachedAppSessionIds.find((id) =>
        state.tabStrip.tabs.some((tab) => pageShowsChat(tabPage(state.tabStrip, tab, live), id)),
      );
      const attached =
        open ??
        recentAttachedChat(summary, (id) =>
          id in state.sessions ? state.sessions[id].updatedAt : undefined,
        );
      if (attached) {
        showCanvasInChat(attached, summary.canvasId);
        return;
      }
      // The list holds only the chats of open folders, so one from a folder
      // since closed or removed is asked for by name.
      let found: SessionSummary | null = null;
      if (summary.attachedAppSessionIds.length > 0) {
        try {
          found = await findSession(summary.attachedAppSessionIds);
        } catch (cause) {
          // One with a code is already on screen, from the bridge itself.
          if (!(cause instanceof Error)) toast.error('Could not open this canvas.');
          else if (!('code' in cause)) toast.error(cause.message);
          return;
        }
        const now = store.getState();
        const movedOn =
          !isWanted() ||
          opening !== latestOpening ||
          now.activeAppSessionId !== state.activeAppSessionId ||
          now.draftChat !== state.draftChat ||
          now.mainView !== state.mainView;
        if (movedOn) return;
      }
      if (found) {
        dispatch({ type: 'SESSION_UPDATED', session: found });
        showCanvasInChat(found.appSessionId, summary.canvasId);
      } else {
        startCanvasChat(summary.canvasId);
      }
    },
    [dispatch, showCanvasInChat, startCanvasChat, store],
  );

  return { openCanvas, showCanvasInChat, startCanvasChat };
}
