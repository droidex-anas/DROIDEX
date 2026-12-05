import { useMemo, useState } from 'react';
import { ArrowRight } from '@droidex/icons';
import { useSidebarContentSearch } from '../hooks/useSidebarContentSearch';
import { shallowEqual, useStoreDispatch, useStoreSelector } from '../hooks/useStore';
import {
  chatDisplayTitle,
  chatMatchesPullRequest,
  pullRequestMatchesQuery,
  isChatHidden,
  type ChatMetadataMap,
} from '../lib/chatMetadata';
import { isSideChat } from '../lib/sideChats';
import { sidebarSearchNotice } from '../lib/sidebarSearchStatus';
import { projectsAnswered } from '../lib/projectThreads';
import { formatRelativeTime } from '../lib/time';
import type { SessionSearchMatch, SessionSummary } from '@droidex/protocol';
import PaletteShell from './PaletteShell';
import SidebarSearchNotice from './SidebarSearchNotice';
import { usePaletteNavigation } from './usePaletteNavigation';

interface SearchEntry {
  session: SessionSummary;
  matches: SessionSearchMatch[];
}

const MAX_ENTRIES = 12;
const RECENT_ENTRIES = 8;
const SNIPPETS_PER_ROW = 2;

export default function SidebarSearch() {
  const dispatch = useStoreDispatch();
  const state = useStoreSelector(
    (current) => ({
      chatMetadata: current.chatMetadata,
      sessionOrder: current.sessionOrder,
      sessions: current.sessions,
      projectThreads: current.knownThreadIds,
      projectsKnown: projectsAnswered(current),
    }),
    shallowEqual,
  );
  const metadata: Partial<ChatMetadataMap> = state.chatMetadata;
  const [query, setQuery] = useState('');
  const { pending, contentResults, searchUnavailable, indexingIncomplete } =
    useSidebarContentSearch(query);

  const entries = useMemo<SearchEntry[]>(() => {
    // A thread cannot be told from a chat until the project graph is known.
    if (!state.projectsKnown) return [];
    const sessions = state.sessionOrder
      .map((id) => state.sessions[id])
      .filter((s): s is SessionSummary => Boolean(s))
      // A project thread is read inside Projects, like the list beneath this.
      .filter((s) => !state.projectThreads.has(s.appSessionId))
      .filter((s) => !isSideChat(s) && !isChatHidden(state.chatMetadata[s.appSessionId]))
      .map((s) => {
        const title = chatDisplayTitle(s, state.chatMetadata[s.appSessionId]);
        return title === s.title ? s : { ...s, title };
      })
      .sort((a, b) => b.updatedAt - a.updatedAt);
    const trimmed = query.trim().toLowerCase();
    if (!trimmed) {
      return sessions.slice(0, RECENT_ENTRIES).map((session) => ({ session, matches: [] }));
    }
    const byId = new Map<string, SearchEntry>();
    for (const session of sessions) {
      const titleHit = session.title.toLowerCase().includes(trimmed);
      const contentMatches = contentResults.get(session.appSessionId);
      const prHit = chatMatchesPullRequest(state.chatMetadata[session.appSessionId], trimmed);
      if (!titleHit && !contentMatches && !prHit) continue;
      byId.set(session.appSessionId, { session, matches: contentMatches ?? [] });
    }
    return [...byId.values()].slice(0, MAX_ENTRIES);
  }, [
    query,
    state.sessionOrder,
    state.sessions,
    state.chatMetadata,
    state.projectThreads,
    state.projectsKnown,
    contentResults,
  ]);

  const close = () => {
    dispatch({ type: 'CLOSE_SIDEBAR_SEARCH' });
  };

  const open = (entry: SearchEntry) => {
    dispatch({ type: 'SET_ACTIVE_SESSION', id: entry.session.appSessionId });
    dispatch({ type: 'SELECT_CHILD', selection: null });
    close();
  };

  const { selected, selectedRowRef, setSelected, handleKeyDown, handleWheel } =
    usePaletteNavigation(query, entries, open, close);

  const now = Date.now();
  const trimmed = query.trim();
  const notice = sidebarSearchNotice({
    queryLength: trimmed.length,
    pending,
    searchUnavailable,
    indexingIncomplete,
    entryCount: entries.length,
  });

  return (
    <PaletteShell
      onClose={close}
      query={query}
      onQueryChange={setQuery}
      onKeyDown={handleKeyDown}
      onResultsWheel={handleWheel}
      placeholder="Search chats, messages, or PRs…"
      inputAriaLabel="Search chats, messages, and PRs"
      enterHint="Open session"
      footerRight={trimmed ? 'Titles, messages, and linked PRs' : 'Try a PR number or URL'}
    >
      {notice ? <SidebarSearchNotice kind={notice.kind} layout={notice.layout} /> : null}
      {entries.map((entry, i) => (
        <button
          key={entry.session.appSessionId}
          ref={i === selected ? selectedRowRef : undefined}
          data-testid="sidebar-search-result"
          onMouseMove={() => {
            setSelected(i);
          }}
          onClick={() => {
            open(entry);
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
      ))}
    </PaletteShell>
  );
}
