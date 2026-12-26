import { useEffect, useMemo, useState } from 'react';
import type { ArtifactRecord, SessionSummary } from '@droidex/protocol';
import { artifactSearchText } from '../../features/library/artifactSearchText';
import { searchLibraryArtifacts } from '../../features/library/libraryClient';
import { useProjects } from '../../features/projects/client';
import { projectOfChat } from '../../features/projects/projectOfChat';
import { useStoreApi } from '../../hooks/useStore';
import { isPathInside } from '../../lib/pathComparison';

export type LibraryScope = 'project' | 'recent';

const MAX_ROWS = 80;
// A folder that is no DROIDEX project has no id to search by, so its files are
// picked out of the Library's latest.
const FOLDER_SCAN_ROWS = 1000;
const SEARCH_DELAY_MS = 120;
const NO_ROWS: readonly ArtifactRecord[] = [];

/**
 * The files the picker offers a chat: its project's or the whole Library's
 * latest, narrowed by a search. Every answer is kept while the picker is open,
 * and a search first narrows the rows already here, so Enter never takes a row
 * the words have ruled out.
 */
export function useAttachableArtifacts({
  appSessionId,
  cwd,
  scope,
  query,
}: {
  appSessionId: string | null;
  cwd: string | null;
  scope: LibraryScope;
  query: string;
}) {
  const store = useStoreApi();
  const { projects } = useProjects();
  const project = useMemo(
    () => projectOfChat(projects, appSessionId, cwd),
    [projects, appSessionId, cwd],
  );
  const projectId = scope === 'project' ? project?.id : undefined;
  const inFolder = scope === 'project' && projectId === undefined;
  const needle = query.trim().toLowerCase();
  const unfilteredKey = `${scope}:${projectId ?? ''}:`;
  const key = unfilteredKey + needle;

  const [answers, setAnswers] = useState<ReadonlyMap<string, readonly ArtifactRecord[]>>(
    () => new Map(),
  );
  const [failure, setFailure] = useState<{ key: string; message: string } | null>(null);
  const answer = answers.get(key);
  const failed = failure?.key === key ? failure.message : null;
  const waiting = answer === undefined && failed === null;

  useEffect(() => {
    if (!waiting) return;
    const sessions: Partial<Record<string, SessionSummary>> = store.getState().sessions;
    const belongsToFolder = (item: ArtifactRecord) => {
      if (isPathInside(cwd, item.sourcePath)) return true;
      if (!item.appSessionId) return false;
      if (item.appSessionId === appSessionId) return true;
      const chat = sessions[item.appSessionId];
      return isPathInside(cwd, chat?.cwd) || isPathInside(chat?.cwd, cwd);
    };
    const timer = window.setTimeout(
      () => {
        void searchLibraryArtifacts({
          ...(needle ? { query: needle } : {}),
          ...(projectId ? { projectId } : {}),
          excludeKind: 'change',
          sortBy: 'recent',
          limit: inFolder ? FOLDER_SCAN_ROWS : MAX_ROWS,
        })
          .then((found) => {
            const rows = (inFolder ? found.filter(belongsToFolder) : found).slice(0, MAX_ROWS);
            setAnswers((current) => new Map(current).set(key, rows));
          })
          .catch((cause: unknown) => {
            const message = cause instanceof Error ? cause.message : 'Try again in a moment.';
            setFailure({ key, message });
          });
      },
      needle ? SEARCH_DELAY_MS : 0,
    );
    return () => {
      window.clearTimeout(timer);
    };
  }, [appSessionId, cwd, inFolder, key, needle, projectId, store, waiting]);

  const known = answers.get(unfilteredKey) ?? NO_ROWS;
  const rows = useMemo(
    () => answer ?? known.filter((item) => artifactSearchText(item).includes(needle)),
    [answer, known, needle],
  );

  return {
    rows,
    projectName: project?.name,
    /** The full answer is on its way; `rows` holds the matches already here. */
    waiting,
    failed,
    retry: () => {
      setFailure(null);
    },
  };
}
