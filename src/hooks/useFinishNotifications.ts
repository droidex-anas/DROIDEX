import { useEffect, useRef } from 'react';
import {
  ackNotificationActivate,
  isDesktop,
  notify,
  onNotificationActivate,
  readPendingNotificationSession,
} from '../lib/desktop';
import { isDocumentVisible, subscribeVisibilityChange } from './useDocumentVisible';
import {
  collectFinishedSessions,
  decideFinishNotification,
  isAppInForeground,
  latestAssistantSnippet,
  loadFinishNotificationSettings,
} from '../lib/finishNotifications';
import { dismissChatCards, pushChatCard } from '../lib/toast';
import { useStoreApi, useStoreDispatch, type Action, type AppState } from './useStore';
import { isChatInView } from '../features/tabs/tabStrip';
import { isProjectLead } from '../lib/listedChats';
import { OUTSIDE_SECRETS_NOTIFICATION } from '../lib/secrets';
import { readProjects, subscribeProjects } from '../features/projects/client';

// Finish notifications: working→idle sessions raise a card in the window, or an
// OS banner while it is in the background. A banner's click opens that chat via a main-process pending queue (push + focus pull);
// a click for a chat the store has not loaded yet waits for that chat. A click
// on a banner from an agent outside DROIDEX opens the oldest card waiting outside DROIDEX.

// A lead's banner opens its Project, which needs the Projects list.
function canOpen(state: AppState, appSessionId: string): boolean {
  if (!Object.hasOwn(state.sessions, appSessionId)) return false;
  return !isProjectLead(state.sessions[appSessionId]) || readProjects().loaded;
}

// Settings covers the chat without changing which one is open.
function isChatSeen(state: AppState, appSessionId: string): boolean {
  return !state.settingsOpen && isChatInView(state, appSessionId);
}

function openChat(state: AppState, dispatch: (action: Action) => void, appSessionId: string): void {
  if (isProjectLead(state.sessions[appSessionId])) {
    // A lead replaced or deleted since it finished has no Project to open.
    const project = readProjects().projects.find(
      (entry) => entry.lead.appSessionId === appSessionId,
    );
    if (project) dispatch({ type: 'OPEN_PROJECT', projectId: project.id });
  } else {
    dispatch({ type: 'SET_ACTIVE_SESSION', id: appSessionId });
    dispatch({ type: 'SELECT_CHILD', selection: null });
  }
  if (state.settingsOpen) dispatch({ type: 'TOGGLE_SETTINGS' });
}

export function useFinishNotifications(enabled: boolean): void {
  const dispatch = useStoreDispatch();
  const store = useStoreApi();
  const previouslyWorking = useRef<Set<string>>(new Set());
  const seeded = useRef(false);
  const lastOpenedRef = useRef<{ id: string; at: number } | null>(null);

  useEffect(() => {
    if (!enabled || !isDesktop()) return;
    // Main owns the pending click, so a push only prompts a read; push and
    // read replies travel separately, and only the latest read may act.
    let generation = 0;
    let readInFlight = false;
    let heldAppSessionId: string | null = null;

    const openSession = (appSessionId: string) => {
      if (appSessionId === OUTSIDE_SECRETS_NOTIFICATION) {
        dispatch({ type: 'SHOW_OUTSIDE_SECRETS', shown: true });
        void ackNotificationActivate(appSessionId);
        return;
      }
      const state = store.getState();
      if (!canOpen(state, appSessionId)) {
        // A reloaded renderer starts from a partial snapshot. Leave the click
        // unacked so main keeps it until the chat loads or the click expires.
        heldAppSessionId = appSessionId;
        return;
      }
      heldAppSessionId = null;
      const now = Date.now();
      if (lastOpenedRef.current?.id === appSessionId && now - lastOpenedRef.current.at < 1500) {
        void ackNotificationActivate(appSessionId);
        return;
      }
      lastOpenedRef.current = { id: appSessionId, at: now };
      openChat(state, dispatch, appSessionId);
      void ackNotificationActivate(appSessionId);
    };

    const readPending = () => {
      const readGeneration = ++generation;
      readInFlight = true;
      void readPendingNotificationSession().then((pending) => {
        if (readGeneration !== generation) return;
        readInFlight = false;
        if (pending) openSession(pending.appSessionId);
        else heldAppSessionId = null;
      });
    };

    const onVisibility = () => {
      if (isDocumentVisible()) readPending();
    };

    const retryHeld = () => {
      if (readInFlight || heldAppSessionId === null) return;
      if (canOpen(store.getState(), heldAppSessionId)) readPending();
    };
    const unsubActivate = onNotificationActivate(readPending);
    const unsubStore = store.subscribe(retryHeld);
    const unsubProjects = subscribeProjects(retryHeld);
    window.addEventListener('focus', readPending);
    const unsubVisibility = subscribeVisibilityChange(onVisibility);
    readPending();

    return () => {
      generation += 1;
      unsubActivate();
      unsubStore();
      unsubProjects();
      window.removeEventListener('focus', readPending);
      unsubVisibility();
    };
  }, [enabled, dispatch, store]);

  useEffect(() => {
    if (!enabled || !isDesktop()) return;

    const review = (sessions: AppState['sessions']) => {
      const { finished, stillWorking } = collectFinishedSessions({
        sessions,
        previouslyWorking: previouslyWorking.current,
      });

      if (!seeded.current) {
        previouslyWorking.current = stillWorking;
        seeded.current = true;
        return;
      }

      previouslyWorking.current = stillWorking;
      if (finished.length === 0) return;

      const settings = loadFinishNotificationSettings();
      const appInForeground = isAppInForeground();

      for (const session of finished) {
        const { appSessionId } = session;
        const decision = decideFinishNotification({
          settings,
          session,
          isActiveSession: isChatSeen(store.getState(), appSessionId),
          assistantSnippet: latestAssistantSnippet(store.getState().transcripts[appSessionId]),
          appInForeground,
        });
        if (decision.kind === 'skip') continue;
        if (decision.kind === 'card') {
          pushChatCard(decision.title, {
            appSessionId,
            provider: session.provider,
            body: decision.body,
            open: () => {
              openChat(store.getState(), dispatch, appSessionId);
            },
          });
          continue;
        }

        void notify(decision.title, decision.body, {
          silent: decision.silent,
          appSessionId,
        }).catch(() => {
          /* permission denied or non-desktop — stay quiet */
        });
      }
    };

    let sessions = store.getState().sessions;
    review(sessions);
    return store.subscribe(() => {
      const state = store.getState();
      const nextSessions = state.sessions;
      dismissChatCards((id) => isChatSeen(state, id) || !Object.hasOwn(nextSessions, id));
      if (nextSessions === sessions) return;
      sessions = nextSessions;
      review(sessions);
    });
  }, [enabled, dispatch, store]);
}
