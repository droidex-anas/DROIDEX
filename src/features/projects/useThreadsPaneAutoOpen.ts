import { useEffect, useRef } from 'react';
import { shallowEqual, useStoreDispatch, useStoreSelector } from '../../hooks/useStore';
import { projectForSession } from '../../lib/projectThreads';

/* The Agents panel earns its place the moment the chat on screen gets its first
   thread, so it opens itself then. A chat opened with threads already in it
   keeps its panel the way the user left it: nothing moves on the way in, and
   closing the panel is never undone here. */

export function useThreadsPaneAutoOpen(): void {
  const dispatch = useStoreDispatch();
  const state = useStoreSelector(
    (current) => ({
      appSessionId: current.activeAppSessionId,
      threadCount:
        projectForSession(current.projects, current.activeAppSessionId)?.threads.length ?? 0,
    }),
    shallowEqual,
  );
  const previous = useRef(state);

  useEffect(() => {
    const before = previous.current;
    previous.current = state;
    if (!state.appSessionId || state.appSessionId !== before.appSessionId) return;
    // One thread is the project's own chat; a second is work worth showing.
    if (before.threadCount === 1 && state.threadCount > 1)
      dispatch({ type: 'OPEN_UTILITY_TOOL', tool: 'threads' });
  }, [state, dispatch]);
}
