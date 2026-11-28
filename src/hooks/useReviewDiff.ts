import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { getGitDiffFiles } from '../lib/git';
import type { DiffFile, DiffScope } from '../types/vcs';

const POLL_MS = 8000;

// What a lazy patch load needs from the list snapshot: `signature` changes
// whenever the patch may have, and `oldPath` pairs a rename with its source.
export interface ReviewFileVersion {
  signature: string;
  diskSignature: string;
  oldPath: string | null;
}

export interface ReviewDiffState {
  files: DiffFile[];
  base: string | null;
  loadingList: boolean;
  signature: string;
  fileVersions: ReadonlyMap<string, ReviewFileVersion>;
  refresh: () => void;
}

// Drives the Review tab's file list, kept fresh with light polling so the view
// tracks the agent's edits. Per-file diffs are loaded lazily by
// useReviewFileDiffs when a section is expanded, so this hook only owns the
// list structure and the per-file versions lazy patch loading reads.
export function useReviewDiff(
  cwd: string,
  scope: DiffScope,
  enabled: boolean,
  appSessionId?: string,
): ReviewDiffState {
  const [files, setFiles] = useState<DiffFile[]>([]);
  const [base, setBase] = useState<string | null>(null);
  const [loadingList, setLoadingList] = useState(false);
  const [fileVersions, setFileVersions] = useState<ReadonlyMap<string, ReviewFileVersion>>(
    new Map(),
  );
  const listReq = useRef(0);
  // In-flight flag: poll ticks consult this so a tick that fires while the
  // previous load is still pending is skipped (no stacked git subprocesses).
  // Direct calls (initial load, dep-change reload, user refresh) bypass the
  // guard via the effect, so a cwd/scope switch always starts a fresh load
  // instead of being blocked by a lingering request for the old scope.
  const inFlight = useRef(false);
  // Tracks the (cwd, scope, appSessionId) tuple that loadingList was last shown
  // for. Background poll ticks must NOT toggle loadingList — only the first
  // load for a given scope/cwd shows the spinner, so the list doesn't flash
  // every POLL_MS cycle.
  const loadedKey = useRef<string | null>(null);

  const loadList = useCallback(() => {
    if (!cwd || !enabled) {
      // Bump the request id so an in-flight load from the previous cwd can't
      // resolve and repopulate the list with stale files, and clear the loading
      // flag since no fetch will complete to do it.
      ++listReq.current;
      inFlight.current = false;
      loadedKey.current = null;
      setFiles([]);
      setBase(null);
      setFileVersions(new Map());
      setLoadingList(false);
      return;
    }
    const key = `${cwd}|${scope}|${appSessionId ?? ''}`;
    const isFirstLoad = loadedKey.current !== key;
    const id = ++listReq.current;
    inFlight.current = true;
    if (isFirstLoad) setLoadingList(true);
    getGitDiffFiles(cwd, scope, appSessionId)
      .then((res) => {
        if (id !== listReq.current) return;
        // Poll results are freshly deserialized; keep the previous array when
        // nothing changed so downstream memos and effects keyed on `files`
        // stay stable across idle polls.
        const nextFiles = res.files.map(({ path, status, additions, deletions, binary }) => ({
          path,
          status,
          additions,
          deletions,
          binary,
        }));
        setFiles((prev) => (JSON.stringify(prev) === JSON.stringify(nextFiles) ? prev : nextFiles));
        // Fresh snapshots retry failed patches on idle polls without invalidating loaded ones.
        setFileVersions(
          new Map(
            res.files.map((file) => [
              file.path,
              {
                signature: JSON.stringify([
                  file.status,
                  file.additions,
                  file.deletions,
                  file.binary,
                  file.fingerprint,
                ]),
                diskSignature: file.diskFingerprint,
                oldPath: file.oldPath,
              },
            ]),
          ),
        );
        setBase(res.base);
        loadedKey.current = key;
        inFlight.current = false;
        if (isFirstLoad) setLoadingList(false);
      })
      .catch(() => {
        if (id === listReq.current) {
          inFlight.current = false;
          // Mark the key settled even on failure so consumers stop waiting on
          // this list; the poll keeps retrying in the background.
          loadedKey.current = key;
          if (isFirstLoad) setLoadingList(false);
        }
      });
  }, [cwd, scope, enabled, appSessionId]);

  // Poll only while the window is visible (no git subprocess churn when the
  // app is in the background); refresh immediately on becoming visible again.
  useEffect(() => {
    loadList();
    if (!enabled) return;
    const tick = () => {
      // Skip ticks while a load is pending so a slow tick can't stack a second
      // git subprocess whose results would be dropped anyway.
      if (!document.hidden && !inFlight.current) loadList();
    };
    const interval = window.setInterval(tick, POLL_MS);
    document.addEventListener('visibilitychange', tick);
    return () => {
      window.clearInterval(interval);
      document.removeEventListener('visibilitychange', tick);
    };
  }, [loadList, enabled]);

  const signature = useMemo(
    () =>
      files
        .map(
          (file) =>
            `${file.path}:${file.status}:${String(file.additions)}:${String(file.deletions)}`,
        )
        .join('\n'),
    [files],
  );

  // Report loading until the current (cwd, scope, session) list has settled,
  // including the render gap between a scope change and the effect that starts
  // the new load (loadingList state lags one commit there). Without this a
  // consumer can read the previous scope's file list as the new scope's
  // settled list.
  const listKey = `${cwd}|${scope}|${appSessionId ?? ''}`;
  const listSettled = !enabled || !cwd || loadedKey.current === listKey;

  return {
    files,
    base,
    loadingList: loadingList || !listSettled,
    signature,
    fileVersions,
    refresh: loadList,
  };
}
