import { useCallback, useEffect, useMemo, useState } from 'react';
import { Folder, Spinner } from '@droidex/icons';
import {
  HARNESSES,
  parseNativeSessionLookup,
  type NativeImportProvider,
  type NativeSessionCandidate,
  type NativeSessionExactLookup,
} from '@droidex/protocol';
import { PROVIDER_MARKS } from '../features/providers/providerIdentity';
import { useNativeSessionImport } from '../hooks/useNativeSessionImport';
import { useStoreDispatch, useStoreSelector } from '../hooks/useStore';
import {
  IMPORT_HARNESSES,
  formatCheckedHarnesses,
  listNativeSessions,
  nativeSessionKey,
  nativeSourceLabel,
  type NativeSessionListResponse,
} from '../lib/nativeSessionImport';
import { workspaceName } from '../lib/workspaces';
import { ImportSessionRow } from './ImportSessionRow';
import { ModelIcon } from './ModelIcon';
import PaletteShell from './PaletteShell';
import { Button } from './ui/Button';
import { Chip } from './ui/Chip';
import { SegmentedControl, type Segment } from './ui/SegmentedControl';
import { usePaletteNavigation } from './usePaletteNavigation';

type HarnessFilter = 'all' | NativeImportProvider;

const HARNESS_SEGMENTS: readonly Segment<HarnessFilter>[] = [
  { value: 'all', label: 'All harnesses', text: 'All' },
  ...IMPORT_HARNESSES.map((provider) => ({
    value: provider,
    label: nativeSourceLabel(provider),
    text: HARNESSES[provider].shortName,
    mark: <ModelIcon provider={PROVIDER_MARKS[provider]} size={14} />,
  })),
];

const QUERY_DEBOUNCE_MS = 120;
const LIST_LIMIT = 80;

function footerSummary(
  loading: boolean,
  stillReading: readonly NativeImportProvider[],
  unread: readonly NativeImportProvider[],
  count: number,
  isExactLookup: boolean,
): string {
  if (loading) return isExactLookup ? 'Looking up session…' : 'Scanning local sessions…';
  const next = stillReading.at(0);
  if (stillReading.length > 1) return `Reading ${String(stillReading.length)} more harnesses…`;
  if (next) return `Reading ${HARNESSES[next].shortName}…`;
  if (unread.length > 0)
    return `Couldn’t read ${unread.map((provider) => HARNESSES[provider].shortName).join(', ')}`;
  if (isExactLookup) {
    if (count > 0) return `${String(count)} exact ${count === 1 ? 'match' : 'matches'}`;
    return 'Direct ID lookup';
  }
  if (count > 0) return `${String(count)} ${count === 1 ? 'session' : 'sessions'}`;
  return IMPORT_HARNESSES.map(nativeSourceLabel).join(', ');
}

export default function ImportSessionPalette() {
  const dispatch = useStoreDispatch();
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
  const [stillReading, setStillReading] = useState<readonly NativeImportProvider[]>([]);
  const [unread, setUnread] = useState<readonly NativeImportProvider[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);

  const trimmedQuery = query.trim();
  const parsedLookup = useMemo(
    () => (trimmedQuery ? parseNativeSessionLookup(trimmedQuery) : null),
    [trimmedQuery],
  );
  const scopedCwd = !parsedLookup && scopeToWorkspace && activeCwd ? activeCwd : undefined;

  useEffect(() => {
    let isStale = false;
    const delay = trimmedQuery && !parsedLookup ? QUERY_DEBOUNCE_MS : 0;
    const fallbackProvider = providerFilter === 'all' ? undefined : providerFilter;
    const effectiveProvider = parsedLookup?.provider ?? fallbackProvider;

    setLoading(true);
    setError(null);

    const show = (next: NativeSessionListResponse) => {
      if (isStale) return;
      setSessions(next.sessions);
      setExactLookup(next.exactLookup ?? null);
      setStillReading(next.stillReading ?? []);
      setUnread(next.unread ?? []);
      setLoading(false);
    };
    const timer = globalThis.setTimeout(() => {
      void listNativeSessions(
        {
          ...(effectiveProvider ? { provider: effectiveProvider } : {}),
          ...(scopedCwd ? { cwd: scopedCwd } : {}),
          ...(trimmedQuery ? { query: trimmedQuery } : {}),
          limit: LIST_LIMIT,
        },
        (part) => {
          // With nothing found yet, the search is still on.
          if (part.sessions.length > 0) show(part);
        },
      )
        .then(show)
        .catch((err: unknown) => {
          if (isStale) return;
          const message = err instanceof Error ? err.message : 'Could not scan local sessions.';
          setSessions([]);
          setExactLookup(null);
          setStillReading([]);
          setError(message);
          setLoading(false);
        });
    }, delay);

    return () => {
      isStale = true;
      globalThis.clearTimeout(timer);
    };
  }, [providerFilter, scopedCwd, trimmedQuery, parsedLookup, reloadNonce]);

  const close = useCallback(() => {
    dispatch({ type: 'CLOSE_IMPORT_SESSION' });
  }, [dispatch]);
  const { importingKey, startImport } = useNativeSessionImport(isOpen, close);

  const navKey = `${providerFilter}:${scopedCwd ?? ''}:${query}`;
  const selectableSessions = loading || error !== null ? [] : sessions;
  const { selected, selectedRowRef, setSelected, handleKeyDown, handleWheel } =
    usePaletteNavigation({
      query: navKey,
      entries: selectableSessions,
      keyOf: nativeSessionKey,
      onEnter: startImport,
      onClose: close,
    });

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
        nameChosen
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
      footerRight={footerSummary(
        loading,
        stillReading,
        unread,
        sessions.length,
        parsedLookup !== null,
      )}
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
              : `No local sessions found in ${formatCheckedHarnesses(IMPORT_HARNESSES.filter((provider) => !unread.includes(provider)))}`}
        </div>
      )}

      {!error &&
        sessions.map((candidate, i) => {
          const key = nativeSessionKey(candidate);
          const isSelected = !loading && i === selected;
          return (
            <ImportSessionRow
              key={key}
              candidate={candidate}
              now={now}
              rowRef={isSelected ? selectedRowRef : undefined}
              selected={isSelected}
              busy={importingKey === key}
              disabled={loading || (importingKey !== null && importingKey !== key)}
              onHover={() => {
                if (!loading) setSelected(i);
              }}
              onSelect={() => {
                startImport(candidate);
              }}
            />
          );
        })}
    </PaletteShell>
  );
}
