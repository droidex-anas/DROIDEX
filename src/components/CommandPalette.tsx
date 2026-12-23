import { useMemo, useState, type ReactNode } from 'react';
import type { SessionSearchMatch, SessionSummary } from '@droidex/protocol';
import { PROVIDER_LABELS, PROVIDER_MARKS } from '../features/providers/providerIdentity';
import { useSidebarContentSearch } from '../hooks/useSidebarContentSearch';
import { shallowEqual, useStoreDispatch, useStoreSelector } from '../hooks/useStore';
import {
  chatDisplayTitle,
  chatMatchesPullRequest,
  isChatHidden,
  pullRequestMatchesQuery,
  type ChatMetadataMap,
} from '../lib/chatMetadata';
import { isListedChat } from '../lib/listedChats';
import { sidebarSearchNotice } from '../lib/sidebarSearchStatus';
import { formatRelativeTime } from '../lib/time';
import type { UtilityTool } from '../lib/utilityPanel';
import { ModelIcon } from './ModelIcon';
import { matchCommands, usePaletteCommands, type PaletteCommand } from './paletteCommands';
import PaletteRow, { PaletteRowDetail } from './PaletteRow';
import PaletteShell from './PaletteShell';
import SidebarSearchNotice from './SidebarSearchNotice';
import { Kbd } from './ui/Kbd';
import { usePaletteNavigation } from './usePaletteNavigation';

interface ChatEntry {
  session: SessionSummary;
  matches: SessionSearchMatch[];
}

type Entry = ChatEntry | PaletteCommand;

const MAX_CHATS = 12;
const RECENT_CHATS = 5;
const SNIPPETS_PER_ROW = 2;

const entryKey = (entry: Entry) => ('run' in entry ? entry.label : entry.session.appSessionId);

function PaletteGroup({ name, children }: { name: string; children: ReactNode }) {
  return (
    <div role="group" aria-label={name} className="pb-2">
      <div className="select-none px-2.5 pb-1 pt-1.5 text-label text-muted">{name}</div>
      {children}
    </div>
  );
}

// The one palette: chats, their messages and pull requests, and commands. The
// sidebar's Search row, its shortcut and the command palette's all open it.
export default function CommandPalette({
  onOpenTool,
}: {
  onOpenTool: (tool: UtilityTool) => void;
}) {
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
  const trimmed = query.trim();
  const { pending, contentResults, searchUnavailable, indexingIncomplete } =
    useSidebarContentSearch(query);
  const commands = usePaletteCommands(onOpenTool);

  const chats = useMemo<ChatEntry[]>(() => {
    const sessions = state.sessionOrder
      .map((id) => state.sessions[id])
      .filter((s): s is SessionSummary => Boolean(s))
      .filter((s) => isListedChat(s) && !isChatHidden(state.chatMetadata[s.appSessionId]))
      .map((s) => {
        const title = chatDisplayTitle(s, state.chatMetadata[s.appSessionId]);
        return title === s.title ? s : { ...s, title };
      })
      .sort((a, b) => b.updatedAt - a.updatedAt);
    const needle = trimmed.toLowerCase();
    if (!needle) {
      return sessions.slice(0, RECENT_CHATS).map((session) => ({ session, matches: [] }));
    }
    const found: ChatEntry[] = [];
    for (const session of sessions) {
      const titleHit = session.title.toLowerCase().includes(needle);
      const contentMatches = contentResults.get(session.appSessionId);
      const prHit = chatMatchesPullRequest(state.chatMetadata[session.appSessionId], needle);
      if (!titleHit && !contentMatches && !prHit) continue;
      found.push({ session, matches: contentMatches ?? [] });
    }
    return found.slice(0, MAX_CHATS);
  }, [trimmed, state.sessionOrder, state.sessions, state.chatMetadata, contentResults]);

  // Typing a command's name puts it on top, where Enter runs it. Otherwise
  // chats lead, so Enter opens the best match.
  const { found, named } = useMemo(() => matchCommands(commands, trimmed), [commands, trimmed]);
  const entries = useMemo<Entry[]>(
    () => (named ? [...found, ...chats] : [...chats, ...found]),
    [named, found, chats],
  );

  const close = () => {
    dispatch({ type: 'CLOSE_COMMAND_PALETTE' });
  };

  const choose = (entry: Entry) => {
    close();
    if ('run' in entry) {
      entry.run();
      return;
    }
    dispatch({ type: 'SET_ACTIVE_SESSION', id: entry.session.appSessionId });
    dispatch({ type: 'SELECT_CHILD', selection: null });
  };

  const { selected, selectedRowRef, setSelected, handleKeyDown, handleWheel } =
    usePaletteNavigation({ query, entries, keyOf: entryKey, onEnter: choose, onClose: close });

  const now = Date.now();
  const notice = sidebarSearchNotice({
    queryLength: trimmed.length,
    pending,
    searchUnavailable,
    indexingIncomplete,
    entryCount: chats.length,
  });

  const row = (entry: Entry) => {
    const index = entries.indexOf(entry);
    const shared = {
      rowRef: index === selected ? selectedRowRef : undefined,
      selected: index === selected,
      onHover: () => {
        setSelected(index);
      },
      onSelect: () => {
        choose(entry);
      },
    };
    if ('run' in entry) {
      const Icon = entry.icon;
      return (
        <PaletteRow
          key={entryKey(entry)}
          {...shared}
          icon={<Icon className="size-icon-md" />}
          label={entry.label}
          trailing={entry.shortcut && <Kbd>{entry.shortcut}</Kbd>}
        />
      );
    }
    const { session, matches } = entry;
    const pullRequests = trimmed ? (metadata[session.appSessionId]?.pullRequests ?? []) : [];
    return (
      <PaletteRow
        key={entryKey(entry)}
        {...shared}
        testId="sidebar-search-result"
        icon={
          <span role="img" aria-label={`${PROVIDER_LABELS[session.provider]} chat`}>
            <ModelIcon provider={PROVIDER_MARKS[session.provider]} size={14} />
          </span>
        }
        label={session.title}
        trailing={
          <span className="shrink-0 text-caption tabular-nums text-muted">
            {formatRelativeTime(session.updatedAt, now)}
          </span>
        }
      >
        {pullRequests
          .filter((pr) => pullRequestMatchesQuery(pr, trimmed))
          .map((pr) => (
            <PaletteRowDetail key={pr.url}>
              #{pr.number} · {pr.title} · {pr.state.toLowerCase()}
            </PaletteRowDetail>
          ))}
        {matches.slice(0, SNIPPETS_PER_ROW).map((match, i) => (
          <PaletteRowDetail key={i}>
            {match.author === 'user' ? 'You: ' : ''}
            {match.snippet}
          </PaletteRowDetail>
        ))}
      </PaletteRow>
    );
  };

  const commandGroup = found.length > 0 && (
    <PaletteGroup name="Commands">{found.map(row)}</PaletteGroup>
  );

  return (
    <PaletteShell
      onClose={close}
      query={query}
      onQueryChange={setQuery}
      onKeyDown={handleKeyDown}
      onResultsWheel={handleWheel}
      placeholder="Search chats, messages, or PRs, or run a command…"
      inputAriaLabel="Command palette: Search chats, messages, and PRs"
      enterHint="Select"
      footerRight={trimmed ? 'Titles, messages, and linked PRs' : 'Try a PR number or URL'}
    >
      {entries.length === 0 && notice ? (
        <SidebarSearchNotice kind={notice.kind} layout="empty" />
      ) : (
        <>
          {named && commandGroup}
          {(trimmed || chats.length > 0) && (
            <PaletteGroup name={trimmed ? 'Chats' : 'Recent chats'}>
              {/* It stands where the chats will, so the rows below stay put. */}
              {notice && <SidebarSearchNotice kind={notice.kind} layout="inline" />}
              {chats.map(row)}
            </PaletteGroup>
          )}
          {!named && commandGroup}
        </>
      )}
    </PaletteShell>
  );
}
