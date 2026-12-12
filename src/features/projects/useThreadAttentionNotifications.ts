import { useEffect, useRef } from 'react';
import { notify } from '../../lib/desktop';
import { isAppInForeground } from '../../lib/finishNotifications';
import { useStoreApi } from '../../hooks/useStore';
import { sessionAttention, type SessionAttentionKind } from '../../lib/sessionAttention';
import { isChatInView } from '../tabs/tabStrip';

/* A project runs while the user is somewhere else, so a thread that stops for
   an approval or a question would otherwise wait unseen. One banner per block,
   naming the thread and its project; clicking it opens that conversation, and
   the chat already on screen never raises one.

   This reads the store imperatively rather than selecting from it: a notifier
   renders nothing, and subscribing the whole app to every project snapshot
   would cost a re-render for work no one sees. */

const LEAD: Record<SessionAttentionKind, string> = {
  approval: 'needs your approval',
  question: 'asked you a question',
};

export function useThreadAttentionNotifications(): void {
  const store = useStoreApi();
  const notified = useRef<Set<string>>(new Set());

  useEffect(() => {
    // The review is a pure function of these inputs plus foreground state, so
    // a commit that leaves every input untouched (streaming text, telemetry)
    // can skip the projects × threads walk entirely. Foreground changes are
    // the one other input, and the listeners below force the review for them.
    let lastInputs: readonly unknown[] = [];
    const review = (force = false) => {
      const state = store.getState();
      const inputs = [
        state.projects,
        state.pendingPermissions,
        state.pendingQuestions,
        state.pendingSecrets,
        state.tabStrip,
        state.activeAppSessionId,
        state.mainView,
      ];
      if (!force && inputs.every((input, i) => input === lastInputs[i])) return;
      lastInputs = inputs;
      for (const project of state.projects) {
        for (const thread of project.threads) {
          if (!thread.ownerAppSessionId) continue;
          const kind = sessionAttention(
            thread.appSessionId,
            state.pendingPermissions,
            state.pendingQuestions,
            state.pendingSecrets,
          );
          const key = `${thread.appSessionId}:${kind ?? ''}`;
          if (!kind) {
            notified.current.delete(`${thread.appSessionId}:approval`);
            notified.current.delete(`${thread.appSessionId}:question`);
            continue;
          }
          if (notified.current.has(key)) continue;
          // Looking at the thread is seeing the request; a banner repeats it.
          // Marking it only once one is sent, so a request first seen on screen
          // still reaches the user after they look away.
          if (isChatInView(state, thread.appSessionId) && isAppInForeground()) continue;
          notified.current.add(key);
          void notify(`${thread.title} ${LEAD[kind]}`, project.title, {
            appSessionId: thread.appSessionId,
          });
        }
      }
    };
    review();
    const unsubscribe = store.subscribe(review);
    // Leaving the app is itself a reason to look again: a request first seen on
    // screen raises nothing then, and nothing else would run this until the
    // next project change.
    const onAway = () => {
      review(true);
    };
    window.addEventListener('blur', onAway);
    document.addEventListener('visibilitychange', onAway);
    return () => {
      unsubscribe();
      window.removeEventListener('blur', onAway);
      document.removeEventListener('visibilitychange', onAway);
    };
  }, [store]);
}
