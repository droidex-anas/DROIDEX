import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { ArrowRight, Check, Folder, Spinner } from '@droidex/icons';
import {
  parseNativeSessionLookup,
  type NativeImportProvider,
  type NativeSessionCandidate,
  type NativeSessionExactLookup,
} from '@droidex/protocol';
import {
  DROID_PROFILE_LOGINS,
  PROVIDER_LABELS,
  PROVIDER_MARKS,
} from '../features/providers/providerIdentity';
import { useStoreApi, useStoreDispatch, useStoreSelector } from '../hooks/useStore';
import {
  formatCheckedHarnesses,
  importNativeSession,
  listNativeSessions,
} from '../lib/nativeSessionImport';
import { formatRelativeTime } from '../lib/time';
import { toast } from '../lib/toast';
import { workspaceName } from '../lib/workspaces';
import { ModelIcon } from './ModelIcon';
import PaletteShell from './PaletteShell';
import { Badge } from './ui/Badge';
import { Button } from './ui/Button';
import { Chip } from './ui/Chip';
import { SegmentedControl, type Segment } from './ui/SegmentedControl';
import { usePaletteNavigation } from './usePaletteNavigation';

type HarnessFilter = 'all' | NativeImportProvider;

const HARNESS_SEGMENTS: readonly Segment<HarnessFilter>[] = [
  { value: 'all', label: 'All harnesses', text: 'All' },
  { value: 'claude', label: PROVIDER_LABELS.claude, text: 'Claude' },
  { value: 'codex', label: PROVIDER_LABELS.codex, text: 'Codex' },
  { value: 'opencode', label: PROVIDER_LABELS.opencode, text: 'OpenCode' },
  { value: 'droid', label: 'Droid CLI', text: 'Droid' },
];

const QUERY_DEBOUNCE_MS = 120;
const LIST_LIMIT = 80;

function candidateKey(candidate: NativeSessionCandidate): string {
  return `${candidate.provider}:${candidate.droidProfile ?? 'main'}:${candidate.nativeSessionId}`;
}

function footerSummary(loading: boolean, count: number, isExactLookup: boolean): string {
  if (loading) return isExactLookup ? 'Looking up session…' : 'Scanning local sessions…';
  if (isExactLookup) {
    if (count > 0) return `${String(count)} exact ${count === 1 ? 'match' : 'matches'}`;
    return 'Direct ID lookup';
  }
  if (count > 0) return `${String(count)} ${count === 1 ? 'session' : 'sessions'}`;
  return 'Claude Code, Codex, OpenCode, Droid CLI';
}

function ImportSessionRow({
  candidate,
  isSelected,
  isImporting,
  isDisabled,
  now,
  rowRef,
  onHover,
  onSelect,
}: {
  candidate: NativeSessionCandidate;
  isSelected: boolean;
  isImporting: boolean;
  isDisabled: boolean;
  now: number;
  rowRef?: RefObject<HTMLButtonElement | null>;
  onHover: () => void;
  onSelect: () => void;
}) {
  const folderLabel = candidate.cwd ? workspaceName(candidate.cwd) : '';
  const providerLabel =
    candidate.provider === 'droid' ? 'Droid CLI' : PROVIDER_LABELS[candidate.provider];
  const metaParts = [
    providerLabel,
    ...(candidate.droidProfile ? [DROID_PROFILE_LOGINS[candidate.droidProfile].label] : []),
    ...(folderLabel ? [folderLabel] : []),
  ];

  let trailingIcon = null;
  if (isImporting) {
    trailingIcon = <Spinner className="size-icon-sm animate-spin text-accent" />;
  } else if (isSelected) {
    trailingIcon = <ArrowRight className="size-icon-sm text-accent" />;
  }

  return (
    <button
      type="button"
      ref={rowRef}
      disabled={isDisabled}
      data-testid="import-session-row"
      onMouseMove={onHover}
      onClick={onSelect}
      className={`w-full flex items-start gap-2.5 rounded-md px-3 py-2 text-left transition-colors ${
        isSelected ? 'bg-elevated dark:bg-active' : ''
      } ${isDisabled ? 'opacity-50' : ''}`}
    >
      <span className="mt-0.5 flex size-icon-md shrink-0 items-center justify-center">
        <ModelIcon provider={PROVIDER_MARKS[candidate.provider]} size={15} />
      </span>
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-2">
          <span className="min-w-0 flex-1 truncate text-body-lg text-primary">
            {candidate.title}
          </span>
          {candidate.existingAppSessionId && (
            <Badge tone="neutral" icon={Check}>
              In DROIDEX
            </Badge>
          )}
          <span className="shrink-0 text-caption tabular-nums text-muted">
            {formatRelativeTime(candidate.updatedAt, now)}
          </span>
        </span>
        <span
          className="mt-0.5 block truncate text-caption text-muted"
          title={candidate.cwd || undefined}
        >
          {metaParts.join(' · ')}
          {candidate.preview ? ` — ${candidate.preview}` : ''}
        </span>
      </span>
      <span className="mt-0.5 flex size-icon-sm shrink-0 items-center justify-center">
        {trailingIcon}
      </span>
    </button>
  );
}

export default function ImportSessionPalette() {
  const dispatch = useStoreDispatch();
  const store = useStoreApi();
  const isOpen = useStoreSelector((current) => current.importSessionOpen);
  const activeCwd = useStoreSelector((current) => {
    const activeSession = current.activeAppSessionId
      ? current.sessions[current.activeAppSessionId]
      : null;
    if (activeSession?.cwd) return activeSession.cwd;
    return current.workspaceCwds[0] ?? '';
  });

  const [query, setQuery] = useState('');
  const [providerFilter, setProviderFilter] = useState<HarnessFilter>('all');
  const [scopeToWorkspace, setScopeToWorkspace] = useState(false);
  const [sessions, setSessions] = useState<NativeSessionCandidate[]>([]);
  const [exactLookup, setExactLookup] = useState<NativeSessionExactLookup | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [importingKey, setImportingKey] = useState<string | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);
  const requestSeqRef = useRef(0);
  const mountedRef = useRef(true);
  const dismissedRef = useRef(false);

  useEffect(() => {
    mountedRef.current = true;
    dismissedRef.current = false;
    return () => {
      mountedRef.current = false;
      dismissedRef.current = true;
    };
  }, []);

  useEffect(() => {
    if (!isOpen) dismissedRef.current = true;
  }, [isOpen]);

  const trimmedQuery = query.trim();
  const parsedLookup = useMemo(
    () => (trimmedQuery ? parseNativeSessionLookup(trimmedQuery) : null),
    [trimmedQuery],
  );
  const scopedCwd = !parsedLookup && scopeToWorkspace && activeCwd ? activeCwd : undefined;

  useEffect(() => {
    const seq = ++requestSeqRef.current;
    const delay = trimmedQuery && !parsedLookup ? QUERY_DEBOUNCE_MS : 0;
    const fallbackProvider = providerFilter === 'all' ? undefined : providerFilter;
    const effectiveProvider = parsedLookup?.provider ?? fallbackProvider;

    setLoading(true);
    setError(null);

    const timer = globalThis.setTimeout(() => {
      void listNativeSessions({
        ...(effectiveProvider ? { provider: effectiveProvider } : {}),
        ...(scopedCwd ? { cwd: scopedCwd } : {}),
        ...(trimmedQuery ? { query: trimmedQuery } : {}),
        limit: LIST_LIMIT,
      })
        .then((next) => {
          if (!mountedRef.current || requestSeqRef.current !== seq) return;
          setSessions(next.sessions);
          setExactLookup(next.exactLookup ?? null);
          setLoading(false);
        })
        .catch((err: unknown) => {
          if (!mountedRef.current || requestSeqRef.current !== seq) return;
          const message = err instanceof Error ? err.message : 'Could not scan local sessions.';
          setSessions([]);
          setExactLookup(null);
          setError(message);
          setLoading(false);
        });
    }, delay);

    return () => {
      globalThis.clearTimeout(timer);
    };
  }, [providerFilter, scopedCwd, trimmedQuery, parsedLookup, reloadNonce]);

  const close = useCallback(() => {
    dismissedRef.current = true;
    dispatch({ type: 'CLOSE_IMPORT_SESSION' });
  }, [dispatch]);

  const handleSelect = useCallback(
    (candidate: NativeSessionCandidate) => {
      if (importingKey !== null || loading || error !== null) return;

      const key = candidateKey(candidate);
      setImportingKey(key);
      void importNativeSession({
        provider: candidate.provider,
        nativeSessionId: candidate.nativeSessionId,
        ...(candidate.droidProfile ? { droidProfile: candidate.droidProfile } : {}),
      })
        .then(({ session, alreadyImported }) => {
          if (session.cwd) {
            dispatch({ type: 'ADD_WORKSPACE', cwd: session.cwd });
          }
          dispatch({ type: 'SESSION_UPDATED', session });
          if (mountedRef.current && !dismissedRef.current && store.getState().importSessionOpen) {
            dispatch({ type: 'SET_ACTIVE_SESSION', id: session.appSessionId });
            dispatch({ type: 'SELECT_CHILD', selection: null });
            close();
          }
          if (!alreadyImported) {
            toast.success(`Imported "${session.title}"`);
          }
        })
        .catch((err: unknown) => {
          if (mountedRef.current) setImportingKey(null);
          const code =
            typeof err === 'object' && err !== null && 'code' in err ? err.code : undefined;
          if (code === 'bridge.unsupported_command') return;
          const message = err instanceof Error ? err.message : 'Could not import this session.';
          toast.error(message);
        });
    },
    [importingKey, loading, error, dispatch, store, close],
  );

  const navKey = `${providerFilter}:${scopedCwd ?? ''}:${query}`;
  const selectableSessions = loading || error !== null ? [] : sessions;
  const { selected, selectedRowRef, setSelected, handleKeyDown, handleWheel } =
    usePaletteNavigation(navKey, selectableSessions, handleSelect, close);

  const selectedCandidate = selectableSessions.at(selected);
  const enterHint = selectedCandidate?.existingAppSessionId ? 'Open session' : 'Import session';
  const now = Date.now();
  const hasFilters = query.trim().length > 0 || providerFilter !== 'all' || scopeToWorkspace;

  const toolbar = (
    <div className="flex items-center justify-between gap-2">
      <SegmentedControl
        label="Filter by harness"
        options={HARNESS_SEGMENTS}
        value={providerFilter}
        onChange={setProviderFilter}
        size="sm"
        tooltipPlacement="bottom"
      />
      {activeCwd && (
        <Chip
          icon={Folder}
          aria-pressed={scopeToWorkspace}
          title={
            scopeToWorkspace
              ? `Showing sessions in ${activeCwd}. Click to show all folders.`
              : `Filter to ${activeCwd}`
          }
          onClick={() => {
            setScopeToWorkspace((prev) => !prev);
          }}
          className="max-w-36"
        >
          <span className="truncate">{workspaceName(activeCwd)}</span>
        </Chip>
      )}
    </div>
  );

  return (
    <PaletteShell
      onClose={close}
      query={query}
      onQueryChange={setQuery}
      onKeyDown={handleKeyDown}
      onResultsWheel={handleWheel}
      placeholder="Search or paste a session ID or resume command…"
      inputAriaLabel="Import session"
      enterHint={enterHint}
      footerRight={footerSummary(loading, sessions.length, parsedLookup !== null)}
      toolbar={toolbar}
    >
      {error && (
        <div className="flex flex-col items-center justify-center gap-3 px-4 py-12 text-center">
          <p className="text-body text-danger">{error}</p>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => {
              setReloadNonce((n) => n + 1);
            }}
          >
            Retry
          </Button>
        </div>
      )}

      {!error && loading && sessions.length === 0 && (
        <div className="flex flex-col items-center justify-center gap-2.5 px-4 py-12 text-center">
          <Spinner className="size-icon-md animate-spin text-muted" />
          <p className="text-body text-muted">
            {parsedLookup ? 'Looking up session…' : 'Scanning local harness sessions…'}
          </p>
        </div>
      )}

      {!error && !loading && sessions.length === 0 && (
        <div className="px-4 py-12 text-center text-body text-muted">
          {exactLookup
            ? `No session "${exactLookup.nativeSessionId}" found in ${formatCheckedHarnesses(exactLookup.checkedProviders)}`
            : hasFilters
              ? 'No matching sessions found'
              : 'No local sessions found in Claude Code, Codex, OpenCode, or Droid CLI'}
        </div>
      )}

      {!error &&
        sessions.map((candidate, i) => {
          const key = candidateKey(candidate);
          const isImporting = importingKey === key;
          return (
            <ImportSessionRow
              key={key}
              candidate={candidate}
              isSelected={!loading && i === selected}
              isImporting={isImporting}
              isDisabled={loading || (importingKey !== null && !isImporting)}
              now={now}
              rowRef={!loading && i === selected ? selectedRowRef : undefined}
              onHover={() => {
                if (!loading) setSelected(i);
              }}
              onSelect={() => {
                handleSelect(candidate);
              }}
            />
          );
        })}
    </PaletteShell>
  );
}
