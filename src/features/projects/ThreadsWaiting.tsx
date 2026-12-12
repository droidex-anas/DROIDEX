import { useMemo } from 'react';
import { Spinner } from '@droidex/icons';
import { Tooltip } from '../../components/ui/Tooltip';
import { useStoreSelector } from '../../hooks/useStore';
import { sessionAttention } from '../../lib/sessionAttention';
import { sessionIsLive } from '../../lib/sessions';
import { useProjects } from './client';
import { plural } from './threadGreeting';

/* Beside the last reply of a chat that ended its turn while its threads work:
   it is asleep on purpose, waiting for their reports, not stuck. Names the
   threads on hover. Nothing shows once none of them is working. */
export function ThreadsWaiting({ appSessionId }: { appSessionId: string }) {
  const { projects } = useProjects();
  const project = projects.find((candidate) =>
    candidate.threads.some((thread) => thread.appSessionId === appSessionId),
  );
  const threads = useMemo(
    () => project?.threads.filter((thread) => thread.ownerAppSessionId === appSessionId) ?? [],
    [project, appSessionId],
  );
  // Serialised, so the selector's value compares equal while nothing changed.
  const working = useStoreSelector((state) =>
    JSON.stringify(
      threads
        .filter((thread) => {
          const session = Object.hasOwn(state.sessions, thread.appSessionId)
            ? state.sessions[thread.appSessionId]
            : undefined;
          // One stopped on an approval or a question needs someone, not time.
          return (
            session !== undefined &&
            sessionIsLive(session) &&
            !sessionAttention(
              thread.appSessionId,
              state.pendingPermissions,
              state.pendingQuestions,
              state.pendingSecrets,
            )
          );
        })
        .map((thread) => thread.title),
    ),
  );
  const names = JSON.parse(working) as string[];
  // A held project moves only when the user resumes it.
  if (names.length === 0 || project?.paused) return null;
  return (
    <Tooltip label={names.join(', ')}>
      <span
        data-testid="threads-waiting"
        className="ml-1.5 flex items-center gap-1.5 px-1 text-label"
      >
        <Spinner
          aria-hidden="true"
          className="h-2.5 w-2.5 motion-safe:animate-spin-slow text-muted"
        />
        <span className="shimmer-text shimmer-slow tabular-nums">
          Waiting for {plural(names.length, 'agent', 'agents')}
        </span>
      </span>
    </Tooltip>
  );
}
