import { useEffect } from 'react';
import { useStoreApi, useStoreDispatch, type AppState } from '../hooks/useStore';
import { chatDisplayTitle, isChatHidden } from '../lib/chatMetadata';
import type { MenuBarChat } from '../lib/desktopContract';
import { isListedChat } from '../lib/listedChats';
import { menuBarApi } from '../lib/menuBar';
import { resolveNewChatCwd, sessionWorkspaceContext, type WorkspaceScope } from '../lib/workspaces';
import { defaultExecutionModeForCwd } from '../lib/worktreeStartPreference';
import { closeBotChat } from './bots/botChatOpen';

const MAX_CHATS = 8;
/** A streaming chat changes many times a second, and its place in the menu hardly ever. */
const PUBLISH_DELAY_MS = 1_000;

/** What DROIDEX's menu bar item needs of this window: the chats it lists, and New chat. */
export default function MenuBarChats({
  workspaceScopes,
}: {
  workspaceScopes: readonly WorkspaceScope[];
}) {
  const api = menuBarApi();
  const store = useStoreApi();
  const dispatch = useStoreDispatch();

  useEffect(() => {
    if (!api) return;
    let published = '';
    let timer: number | undefined;
    const publish = () => {
      timer = undefined;
      const chats = recentChats(store.getState(), workspaceScopes);
      const key = JSON.stringify(chats);
      if (key === published) return;
      published = key;
      api.setChats(chats).catch((error: unknown) => {
        console.error('[menu-bar] The chats were not published', error);
      });
    };
    publish();
    let { sessions, chatMetadata } = store.getState();
    const stop = store.subscribe(() => {
      const state = store.getState();
      if (state.sessions === sessions && state.chatMetadata === chatMetadata) return;
      ({ sessions, chatMetadata } = state);
      timer ??= window.setTimeout(publish, PUBLISH_DELAY_MS);
    });
    return () => {
      stop();
      window.clearTimeout(timer);
    };
  }, [api, store, workspaceScopes]);

  useEffect(() => {
    if (!api) return;
    const collect = () => {
      void api.takeNewChat().then((isWanted) => {
        if (!isWanted) return;
        const { activeAppSessionId, sessions, draftChat, settingsOpen } = store.getState();
        const active = activeAppSessionId ? sessions[activeAppSessionId] : null;
        const cwd = resolveNewChatCwd(active, draftChat);
        // Its chat and Settings would cover the new one.
        closeBotChat();
        if (settingsOpen) dispatch({ type: 'TOGGLE_SETTINGS' });
        dispatch({ type: 'START_CHAT', cwd, executionMode: defaultExecutionModeForCwd(cwd) });
      });
    };
    collect();
    return api.onNewChat(collect);
  }, [api, store, dispatch]);

  return null;
}

function recentChats(
  { sessions, chatMetadata }: AppState,
  scopes: readonly WorkspaceScope[],
): MenuBarChat[] {
  return Object.values(sessions)
    .filter((session) => isListedChat(session) && !isChatHidden(chatMetadata[session.appSessionId]))
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, MAX_CHATS)
    .map((session) => {
      const { appSessionId, workspaceKind, cwd, updatedAt } = session;
      const place = workspaceKind === 'none' ? null : sessionWorkspaceContext(cwd, scopes);
      return {
        appSessionId,
        title: chatDisplayTitle(session, chatMetadata[appSessionId]),
        project: place && place.kind !== 'none' ? place.workspaceName : null,
        // To the minute, which is as close as the menu says it.
        updatedAt: Math.floor(updatedAt / 60_000) * 60_000,
      };
    });
}
