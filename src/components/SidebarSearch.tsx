import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowRight, Spinner } from '@droidex/icons';
import {
  parseNativeSessionLookup,
  type NativeSessionCandidate,
  type NativeSessionExactLookup,
  type SessionSearchMatch,
  type SessionSummary,
} from '@droidex/protocol';
import { toast } from '../lib/toast';
import { PROVIDER_LABELS, PROVIDER_MARKS } from '../features/providers/providerIdentity';
import { useSidebarContentSearch } from '../hooks/useSidebarContentSearch';
import { shallowEqual, useStoreDispatch, useStoreSelector } from '../hooks/useStore';
import {
  chatDisplayTitle,
  chatMatchesPullRequest,
  pullRequestMatchesQuery,
  isChatHidden,
  type ChatMetadataMap,
} from '../lib/chatMetadata';
import { isListedChat } from '../lib/listedChats';
import {
  formatCheckedHarnesses,
  importNativeSession,
  listNativeSessions,
} from '../lib/nativeSessionImport';
import { sidebarSearchNotice } from '../lib/sidebarSearchStatus';
import {
  nextWiderSearchTimeRange,
  readSidebarSearchTimeRange,
  SIDEBAR_SEARCH_TIME_RANGES,
  sidebarSearchEmptyMessage,
  sidebarSearchMinTs,
  writeSidebarSearchTimeRange,
  type SidebarSearchTimeRange,
} from '../lib/sidebarSearchTimeRange';
import { formatRelativeTime } from '../lib/time';
import { ModelIcon } from './ModelIcon';
import PaletteShell from './PaletteShell';
import SidebarSearchNotice from './SidebarSearchNotice';
import { Badge } from './ui/Badge';
import { SegmentedControl } from './ui/SegmentedControl';
import { usePaletteNavigation } from './usePaletteNavigation';

interface SearchEntry {
  session: SessionSummary;
  matches: SessionSearchMatch[];
}

type SearchRow =
  | { kind: 'session'; key: string; entry: SearchEntry }
  | { kind: 'import'; key: string; candidate: NativeSessionCandidate };

const MAX_ENTRIES = 12;
const RECENT_ENTRIES = 8;
const SNIPPETS_PER_ROW = 2;

function nativeCandidateKey(candidate: NativeSessionCandidate): string {
  return `import:${candidate.provider}:${candidate.droidProfile ?? 'default'}:${candidate.nativeSessionId}`;
}

function folderBasename(cwd: string): string {
  const clean = cwd.replace(/[\\/]+$/, '');
  if (!clean) return '';
  const parts = clean.split(/[\\/]/);
  return parts[parts.length - 1] ?? clean;
}

function sessionMatchesLookupId(session: SessionSummary, nativeSessionId: string): boolean {
  return (
    session.appSessionId === nativeSessionId ||
    session.providerSessionId === nativeSessionId ||
    session.resumeId === nativeSessionId
  );
}

export default function SidebarSearch() {
  const dispatch = useStoreDispatch();
  const state = useStoreSelector(
    (current) => ({
      chatMetadata: current.chatMetadata,
      sessionOrder: current.sessionOrder,
      sessions: current.sessions,
    }),
    shallowEqual,
  );
  const metadata: Partial<ChatMetadataMap> = state.chatMetadata;
  const [query, setQuery] = useState('');
  const [timeRange, setTimeRange] = useState<SidebarSearchTimeRange>(() =>
    readSidebarSearchTimeRange(),
  );
  const [nativeCandidates, setNativeCandidates] = useState<NativeSessionCandidate[]>([]);
  const [nativeExactLookup, setNativeExactLookup] = useState<NativeSessionExactLookup | null>(null);
  const [nativeLookupPending, setNativeLookupPending] = useState(false);
  const [importingKey, setImportingKey] = useState<string | null>(null);
  const lookupSeqRef = useRef(0);
  const mountedRef = useRef(true);
  const dismissedRef = useRef(false);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const handleTimeRangeChange = (next: SidebarSearchTimeRange) => {
    setTimeRange(next);
    writeSidebarSearchTimeRange(next);
  };

  const trimmed = query.trim();
  const parsedLookup = useMemo(
    () => (trimmed ? parseNativeSessionLookup(trimmed) : null),
    [trimmed],
  );
  // Keep minTs stable across re-renders (like hover selection) and recompute
  // only when the user changes the time filter.
  const minTs = useMemo(() => sidebarSearchMinTs(timeRange, Date.now()), [timeRange]);
  const contentQuery = parsedLookup ? parsedLookup.nativeSessionId : query;
  const { pending, contentResults, searchUnavailable, indexingIncomplete } =
    useSidebarContentSearch(contentQuery, parsedLookup ? undefined : minTs);

  useEffect(() => {
    const seq = ++lookupSeqRef.current;
    if (!parsedLookup) {
      setNativeCandidates([]);
      setNativeExactLookup(null);
      setNativeLookupPending(false);
      return;
    }

    setNativeLookupPending(true);
    void listNativeSessions({
      ...(parsedLookup.provider ? { provider: parsedLookup.provider } : {}),
      query: trimmed,
    })
      .then((res) => {
        if (!mountedRef.current || lookupSeqRef.current !== seq) return;
        setNativeCandidates(res.sessions);
        setNativeExactLookup(res.exactLookup ?? null);
        setNativeLookupPending(false);
      })
      .catch(() => {
        if (!mountedRef.current || lookupSeqRef.current !== seq) return;
        setNativeCandidates([]);
        setNativeExactLookup(null);
        setNativeLookupPending(false);
      });
  }, [trimmed, parsedLookup]);

  const rows = useMemo<SearchRow[]>(() => {
    const sessions = state.sessionOrder
      .map((id) => state.sessions[id])
      .filter((s): s is SessionSummary => Boolean(s))
      .filter((s) => isListedChat(s) && !isChatHidden(state.chatMetadata[s.appSessionId]))
      .map((s) => {
        const title = chatDisplayTitle(s, state.chatMetadata[s.appSessionId]);
        return title === s.title ? s : { ...s, title };
      })
      .sort((a, b) => b.updatedAt - a.updatedAt);

    const lowered = trimmed.toLowerCase();
    if (!lowered) {
      return sessions.slice(0, RECENT_ENTRIES).map((session) => ({
        kind: 'session',
        key: session.appSessionId,
        entry: { session, matches: [] },
      }));
    }

    const exactOwned: SearchEntry[] = [];
    const otherOwned: SearchEntry[] = [];
    const includedOwnedIds = new Set<string>();

    for (const session of sessions) {
      const idHit = parsedLookup
        ? sessionMatchesLookupId(session, parsedLookup.nativeSessionId) &&
          (!parsedLookup.provider || session.provider === parsedLookup.provider)
        : false;
      const inTimeRange = minTs === undefined || session.updatedAt >= minTs;
      const titleHit = inTimeRange && session.title.toLowerCase().includes(lowered);
      const contentMatches = contentResults.get(session.appSessionId);
      const prHit =
        inTimeRange && chatMatchesPullRequest(state.chatMetadata[session.appSessionId], lowered);
      if (!idHit && !titleHit && !contentMatches && !prHit) continue;
      const entry: SearchEntry = { session, matches: contentMatches ?? [] };
      includedOwnedIds.add(session.appSessionId);
      if (idHit) exactOwned.push(entry);
      else otherOwned.push(entry);
    }

    const importRows: SearchRow[] = parsedLookup
      ? nativeCandidates
          .filter(
            (candidate) =>
              !candidate.existingAppSessionId ||
              !includedOwnedIds.has(candidate.existingAppSessionId),
          )
          .map((candidate) => ({
            kind: 'import',
            key: nativeCandidateKey(candidate),
            candidate,
          }))
      : [];

    const exactOwnedRows: SearchRow[] = exactOwned.map((entry) => ({
      kind: 'session',
      key: entry.session.appSessionId,
      entry,
    }));
    const otherOwnedRows: SearchRow[] = otherOwned
      .slice(0, Math.max(0, MAX_ENTRIES - exactOwnedRows.length))
      .map((entry) => ({
        kind: 'session',
        key: entry.session.appSessionId,
        entry,
      }));

    return [...exactOwnedRows, ...importRows, ...otherOwnedRows];
  }, [
    trimmed,
    parsedLookup,
    minTs,
    nativeCandidates,
    state.sessionOrder,
    state.sessions,
    state.chatMetadata,
    contentResults,
  ]);

  const close = () => {
    dismissedRef.current = true;
    dispatch({ type: 'CLOSE_SIDEBAR_SEARCH' });
  };

  const openRow = (row: SearchRow) => {
    if (row.kind === 'session') {
      dispatch({ type: 'SET_ACTIVE_SESSION', id: row.entry.session.appSessionId });
      dispatch({ type: 'SELECT_CHILD', selection: null });
      close();
      return;
    }
    if (importingKey) return;
    const candidate = row.candidate;
    if (candidate.existingAppSessionId && candidate.existingAppSessionId in state.sessions) {
      dispatch({ type: 'SET_ACTIVE_SESSION', id: candidate.existingAppSessionId });
      dispatch({ type: 'SELECT_CHILD', selection: null });
      close();
      return;
    }

    const key = row.key;
    setImportingKey(key);
    void importNativeSession({
      provider: candidate.provider,
      nativeSessionId: candidate.nativeSessionId,
      ...(candidate.droidProfile ? { droidProfile: candidate.droidProfile } : {}),
    })
      .then(({ session, alreadyImported }) => {
        if (!mountedRef.current) return;
        setImportingKey(null);
        if (dismissedRef.current) return;
        if (session.cwd) {
          dispatch({ type: 'ADD_WORKSPACE', cwd: session.cwd });
        }
        dispatch({ type: 'SESSION_UPDATED', session });
        dispatch({ type: 'SET_ACTIVE_SESSION', id: session.appSessionId });
        dispatch({ type: 'SELECT_CHILD', selection: null });
        close();
        if (!alreadyImported) {
          const providerLabel =
            candidate.provider === 'droid' ? 'Droid CLI' : PROVIDER_LABELS[candidate.provider];
          toast.success(`Imported from ${providerLabel}`);
        }
      })
      .catch((err: unknown) => {
        if (!mountedRef.current) return;
        setImportingKey(null);
        const message = err instanceof Error ? err.message : 'Could not import session.';
        toast.error(message);
      });
  };

  const { selected, selectedRowRef, setSelected, handleKeyDown, handleWheel } =
    usePaletteNavigation(`${timeRange}\0${query}`, rows, openRow, close);

  const now = Date.now();
  const activeRow = rows.at(selected);
  const enterHint =
    activeRow?.kind === 'import' && !activeRow.candidate.existingAppSessionId
      ? 'Import session'
      : 'Open session';
  const showExactLookupNotFound =
    parsedLookup !== null &&
    !nativeLookupPending &&
    !pending &&
    rows.length === 0 &&
    nativeExactLookup !== null;
  const notice = showExactLookupNotFound
    ? null
    : sidebarSearchNotice({
        queryLength: trimmed.length,
        pending: pending || nativeLookupPending,
        searchUnavailable,
        indexingIncomplete: parsedLookup ? false : indexingIncomplete,
        entryCount: rows.length,
      });
  const widenOption =
    trimmed.length > 0 && !parsedLookup && rows.length === 0 && !pending && !nativeLookupPending
      ? nextWiderSearchTimeRange(timeRange)
      : null;

  return (
    <PaletteShell
      onClose={close}
      query={query}
      onQueryChange={setQuery}
      onKeyDown={handleKeyDown}
      onResultsWheel={handleWheel}
      placeholder="Search chats, messages, PRs, or paste a session ID…"
      inputAriaLabel="Search chats, messages, PRs, or paste a session ID"
      enterHint={enterHint}
      toolbar={
        <SegmentedControl
          label="Search time range"
          size="sm"
          options={SIDEBAR_SEARCH_TIME_RANGES}
          value={timeRange}
          onChange={handleTimeRangeChange}
        />
      }
      footerRight={
        parsedLookup
          ? 'Session ID lookup'
          : trimmed
            ? 'Titles, messages, and linked PRs'
            : 'Try a PR number, URL, or session ID'
      }
    >
      {showExactLookupNotFound ? (
        <div className="px-4 py-12 text-center text-body text-muted">
          No session &ldquo;{nativeExactLookup.nativeSessionId}&rdquo; found in{' '}
          {formatCheckedHarnesses(nativeExactLookup.checkedProviders)}
        </div>
      ) : null}
      {!showExactLookupNotFound && notice ? (
        <SidebarSearchNotice
          kind={notice.kind}
          layout={notice.layout}
          emptyMessage={sidebarSearchEmptyMessage(timeRange, trimmed.length > 0)}
          action={
            widenOption
              ? {
                  label: widenOption.label,
                  onClick: () => {
                    handleTimeRangeChange(widenOption.range);
                  },
                }
              : undefined
          }
        />
      ) : null}
      {rows.map((row, i) => {
        if (row.kind === 'import') {
          const { candidate } = row;
          const isImporting = importingKey === row.key;
          const providerLabel =
            candidate.provider === 'droid' ? 'Droid CLI' : PROVIDER_LABELS[candidate.provider];
          const folderLabel = folderBasename(candidate.cwd);
          const subtitle = [candidate.title, folderLabel].filter(Boolean).join(' · ');

          return (
            <button
              key={row.key}
              ref={i === selected ? selectedRowRef : undefined}
              data-testid="sidebar-search-import-row"
              disabled={importingKey !== null}
              onMouseMove={() => {
                setSelected(i);
              }}
              onClick={() => {
                openRow(row);
              }}
              className={`w-full flex items-start gap-3 rounded-md px-2.5 py-2.5 text-left transition-colors ${
                i === selected ? 'bg-elevated dark:bg-active' : ''
              } ${importingKey !== null && !isImporting ? 'opacity-60' : ''}`}
            >
              <span className="mt-0.5 shrink-0">
                <ModelIcon provider={PROVIDER_MARKS[candidate.provider]} size={15} />
              </span>
              <span className="min-w-0 flex-1">
                <span className="flex items-center gap-2">
                  <span className="min-w-0 flex-1 truncate text-body-lg text-primary">
                    Import this session
                  </span>
                  <Badge tone="accent">{providerLabel}</Badge>
                  <span className="shrink-0 text-caption tabular-nums text-muted">
                    {formatRelativeTime(candidate.updatedAt, now)}
                  </span>
                </span>
                {subtitle ? (
                  <span className="mt-0.5 block truncate text-caption text-muted">{subtitle}</span>
                ) : null}
              </span>
              {isImporting ? (
                <Spinner className="mt-0.5 size-icon-sm shrink-0 animate-spin text-accent" />
              ) : i === selected ? (
                <ArrowRight className="mt-0.5 size-icon-sm shrink-0 text-accent" />
              ) : null}
            </button>
          );
        }

        const { entry } = row;
        return (
          <button
            key={row.key}
            ref={i === selected ? selectedRowRef : undefined}
            data-testid="sidebar-search-result"
            onMouseMove={() => {
              setSelected(i);
            }}
            onClick={() => {
              openRow(row);
            }}
            className={`w-full flex items-start gap-3 rounded-md px-2.5 py-2.5 text-left transition-colors ${
              i === selected ? 'bg-elevated dark:bg-active' : ''
            }`}
          >
            <span className="min-w-0 flex-1">
              <span className="flex items-center gap-2">
                <span className="min-w-0 flex-1 truncate text-body-lg text-primary">
                  {entry.session.title}
                </span>
                <span className="shrink-0 text-caption tabular-nums text-muted">
                  {formatRelativeTime(entry.session.updatedAt, now)}
                </span>
              </span>
              {trimmed &&
                metadata[entry.session.appSessionId]?.pullRequests
                  ?.filter((pr) => pullRequestMatchesQuery(pr, trimmed))
                  .map((pr) => (
                    <span
                      key={pr.url}
                      className="mt-0.5 block truncate text-caption tabular-nums text-muted"
                    >
                      #{pr.number} · {pr.title} · {pr.state.toLowerCase()}
                    </span>
                  ))}
              {entry.matches.slice(0, SNIPPETS_PER_ROW).map((m, j) => (
                <span key={j} className="mt-0.5 block truncate text-caption text-muted">
                  {m.author === 'user' ? 'You: ' : ''}
                  {m.snippet}
                </span>
              ))}
            </span>
            {i === selected && <ArrowRight className="mt-0.5 size-icon-sm shrink-0 text-accent" />}
          </button>
        );
      })}
    </PaletteShell>
  );
}
