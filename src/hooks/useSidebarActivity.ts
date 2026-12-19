import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import type { AppState } from './useStore';
import type { SessionSummary } from '@droidex/protocol';
import { linkedPrsDone } from '../lib/chatMetadata';
import { sessionIsUnread } from '../lib/sessions';
import { toast } from '../lib/toast';
import { activityReason } from '../lib/activityReason';
import {
  activitySection,
  canSettleSession,
  chatActivitySignals,
  pruneReopenedSessions,
  pruneSettledSessions,
  inActivityScope,
  sessionActivityStatus,
  type ActivityStatus,
  type SidebarActivityPreferences,
} from '../lib/sidebarActivity';
import {
  sidebarPreferences,
  subscribeSidebarPreferences,
  updateSidebarPreferences,
} from '../lib/sidebarPreferences';
import { useActivityDigests } from './useActivityDigests';
import type { ActivityDigest } from '../lib/activityDigest';

// A persisted digest is only trusted while the chat has not moved past it.
function freshDigest(
  digests: Partial<Record<string, ActivityDigest>>,
  session: SessionSummary,
): ActivityDigest | undefined {
  const digest = digests[session.appSessionId];
  return digest && digest.at >= session.updatedAt ? digest : undefined;
}

function toastSaveFailed(): void {
  toast.error('Could not save sidebar preferences. Check available disk space and try again.');
}

// Sidebar preferences stay local to this profile; runtime status comes from the store.
export function useSidebarActivity(
  state: Pick<
    AppState,
    | 'pendingPermissions'
    | 'pendingQuestions'
    | 'pendingSecrets'
    | 'activeAppSessionId'
    | 'sessionLastSeen'
    | 'sessions'
    | 'chatMetadata'
  >,
) {
  const preferences = useSyncExternalStore(
    subscribeSidebarPreferences,
    sidebarPreferences,
    sidebarPreferences,
  );

  useEffect(() => {
    // Read the owner, not this render's copy: a sidebar request may have
    // settled or reopened a chat since this render.
    const latest = sidebarPreferences();
    const settled = pruneSettledSessions(latest.settled, state.sessions, state.chatMetadata);
    const reopened = pruneReopenedSessions(latest.reopened, state.chatMetadata);
    if (settled === latest.settled && reopened === latest.reopened) return;
    // Pruning is authoritative in memory even when persistence is unavailable.
    // This makes the reactive effect converge instead of retrying on every token.
    if (!updateSidebarPreferences({ ...latest, settled, reopened }, 'keep')) toastSaveFailed();
  }, [preferences, state.sessions, state.chatMetadata]);

  function update(next: SidebarActivityPreferences) {
    if (!updateSidebarPreferences(next)) toastSaveFailed();
  }

  const digests = useActivityDigests(preferences.view === 'activity');

  const {
    pendingPermissions,
    pendingQuestions,
    pendingSecrets,
    activeAppSessionId,
    sessionLastSeen,
    chatMetadata,
  } = state;

  // Opening a chat marks it read, which would move it out from under the
  // pointer. The chat just opened keeps counting as unread, and so keeps its
  // place, until the user opens another. Opening also writes the last-seen
  // map, so whether it was unread is read from the one before.
  const [opened, setOpened] = useState({
    id: activeAppSessionId,
    lastSeen: sessionLastSeen,
    held: false,
  });
  if (opened.id !== activeAppSessionId || opened.lastSeen !== sessionLastSeen) {
    const known: Partial<Record<string, SessionSummary>> = state.sessions;
    const session = activeAppSessionId ? known[activeAppSessionId] : undefined;
    const held =
      opened.id === activeAppSessionId
        ? opened.held
        : session !== undefined &&
          sessionIsUnread(session, opened.id, opened.lastSeen[session.appSessionId]);
    setOpened({ id: activeAppSessionId, lastSeen: sessionLastSeen, held });
  }
  const heldId = opened.held ? opened.id : null;

  const signalsFor = useCallback(
    (session: SessionSummary) => {
      const signals = chatActivitySignals(
        session,
        {
          pendingPermissions,
          pendingQuestions,
          pendingSecrets,
          activeAppSessionId,
          sessionLastSeen,
          chatMetadata,
        },
        { settled: preferences.settled, reopened: preferences.reopened },
      );
      return {
        ...signals,
        awaitingReply: freshDigest(digests, session)?.awaitingReply ?? false,
        unread: signals.unread || session.appSessionId === heldId,
      };
    },
    [
      digests,
      pendingPermissions,
      pendingQuestions,
      pendingSecrets,
      activeAppSessionId,
      sessionLastSeen,
      chatMetadata,
      preferences.settled,
      preferences.reopened,
      heldId,
    ],
  );
  const statusFor = useCallback(
    (session: SessionSummary): ActivityStatus =>
      sessionActivityStatus(session, signalsFor(session)),
    [signalsFor],
  );
  const sectionFor = useCallback(
    (session: SessionSummary) => {
      const signals = signalsFor(session);
      return activitySection(sessionActivityStatus(session, signals));
    },
    [signalsFor],
  );

  const reasonFor = useCallback(
    (session: SessionSummary, status: ActivityStatus) =>
      activityReason(status, {
        session,
        permission: pendingPermissions[session.appSessionId]?.[0],
        question: pendingQuestions[session.appSessionId]?.[0],
        secret: pendingSecrets[session.appSessionId]?.[0],
        digest: freshDigest(digests, session),
      }),
    [digests, pendingPermissions, pendingQuestions, pendingSecrets],
  );

  const inScope = useCallback(
    (session: SessionSummary, now: number) => inActivityScope(statusFor(session), session, now),
    [statusFor],
  );

  return {
    preferences,
    update,
    view: preferences.view,
    statusFor,
    sectionFor,
    reasonFor,
    inScope,
    settle: (session: SessionSummary) => {
      const status = statusFor(session);
      if (!canSettleSession(status)) return;
      const latest = sidebarPreferences();
      update({
        ...latest,
        settled: { ...latest.settled, [session.appSessionId]: session.updatedAt },
      });
    },
    // Clearing the manual marker is not enough for a chat whose pull requests
    // all closed: without the override it would settle again immediately.
    reopen: (session: SessionSummary) => {
      const id = session.appSessionId;
      const latest = sidebarPreferences();
      const settled = Object.fromEntries(
        Object.entries(latest.settled).filter(([settledId]) => settledId !== id),
      );
      const overridesPrs = linkedPrsDone(chatMetadata[id]) && !latest.reopened.includes(id);
      const reopened = overridesPrs ? [...latest.reopened, id] : latest.reopened;
      update({ ...latest, settled, reopened });
    },
  };
}
