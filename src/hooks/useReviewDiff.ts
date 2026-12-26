import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { startFocusedPoll } from './useDocumentVisible';
import { getGitDiffFiles } from '../lib/git';
import type { DiffBasis, DiffFile, DiffScope } from '../types/vcs';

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
  loadingList: boolean;
  /** The last read failed, so an empty list does not mean there are no changes. */
  failed: boolean;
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
  { appSessionId, since }: DiffBasis = {},
): ReviewDiffState {
  const [files, setFiles] = useState<DiffFile[]>([]);
  const [loadingList, setLoadingList] = useState(false);
  const [failed, setFailed] = useState(false);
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
      setFileVersions(new Map());
      setLoadingList(false);
      setFailed(false);
      return;
    }
    const key = `${cwd}|${scope}|${appSessionId ?? ''}|${since ?? ''}`;
    const isFirstLoad = loadedKey.current !== key;
    const id = ++listReq.current;
    inFlight.current = true;
    if (isFirstLoad) setLoadingList(true);
    getGitDiffFiles(cwd, scope, appSessionId, since)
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
        loadedKey.current = key;
        inFlight.current = false;
        setFailed(false);
        if (isFirstLoad) setLoadingList(false);
      })
      .catch(() => {
        if (id === listReq.current) {
          inFlight.current = false;
          // Mark the key settled even on failure so consumers stop waiting on
          // this list; the poll keeps retrying in the background.
          loadedKey.current = key;
          setFailed(true);
          if (isFirstLoad) {
            // What is listed belongs to the previous folder or scope.
            setFiles([]);
            setFileVersions(new Map());
            setLoadingList(false);
          }
        }
      });
  }, [cwd, scope, enabled, appSessionId, since]);

  useEffect(() => {
    loadList();
    if (!enabled) return;
    return startFocusedPoll(POLL_MS, 3, () => {
      if (!inFlight.current) loadList();
    });
  }, [loadList, enabled]);

  const refresh = useCallback(() => {
    // Shows the retry as loading, which a background poll does not.
    if (failed) loadedKey.current = null;
    loadList();
  }, [failed, loadList]);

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
  const listKey = `${cwd}|${scope}|${appSessionId ?? ''}|${since ?? ''}`;
  const listSettled = !enabled || !cwd || loadedKey.current === listKey;

  return {
    files,
    loadingList: loadingList || !listSettled,
    failed,
    signature,
    fileVersions,
    refresh,
  };
}
