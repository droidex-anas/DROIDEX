import { useMemo, useState, type ReactNode } from 'react';
import {
  teammateOf,
  type NativeSessionCandidate,
  type ParsedNativeSessionLookup,
  type SessionSearchMatch,
  type SessionSummary,
} from '@droidex/protocol';
import { PROVIDER_LABELS, PROVIDER_MARKS } from '../features/providers/providerIdentity';
import { useTeammates } from '../features/teammates/client';
import { TeammateFace } from '../features/teammates/TeammateFace';
import { useNativeSessionImport } from '../hooks/useNativeSessionImport';
import { useNativeSessionLookup } from '../hooks/useNativeSessionLookup';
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
import { isSideChat } from '../lib/sideChats';
import { nativeSessionKey } from '../lib/nativeSessionImport';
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
import type { UtilityTool } from '../lib/utilityPanel';
import { ImportSessionRow } from './ImportSessionRow';
import { ModelIcon } from './ModelIcon';
import { matchCommands, usePaletteCommands, type PaletteCommand } from './paletteCommands';
import PaletteRow, { PaletteRowDetail } from './PaletteRow';
import PaletteShell from './PaletteShell';
import SidebarSearchNotice from './SidebarSearchNotice';
import { Kbd } from './ui/Kbd';
import { SegmentedControl } from './ui/SegmentedControl';
import { usePaletteNavigation } from './usePaletteNavigation';
import { useViewportLayout } from '../hooks/useViewportLayout';

interface ChatEntry {
  session: SessionSummary;
  matches: SessionSearchMatch[];
  /** The pasted session ID is this chat's own. */
  isNamed?: boolean;
}

type Entry = ChatEntry | NativeSessionCandidate | PaletteCommand;

const MAX_CHATS = 12;
const RECENT_CHATS = 5;
const SNIPPETS_PER_ROW = 2;

function entryKey(entry: Entry): string {
  if ('run' in entry) return entry.id ?? entry.label;
  return 'session' in entry ? entry.session.appSessionId : nativeSessionKey(entry);
}

const isNamedBy = (session: SessionSummary, lookup: ParsedNativeSessionLookup) =>
  (!lookup.provider || session.provider === lookup.provider) &&
  [session.appSessionId, session.providerSessionId, session.resumeId].includes(
    lookup.nativeSessionId,
  );

function PaletteGroup({ name, children }: { name: string; children: ReactNode }) {
  return (
    <div role="group" aria-label={name} className="pb-2">
      <div className="select-none px-2.5 pb-1 pt-1.5 text-label text-muted">{name}</div>
      {children}
    </div>
  );
}

// The one palette: chats, their messages and pull requests, a session of
// another app by its pasted ID, and commands. The sidebar's Search row, its
// shortcut and the command palette's all open it.
export default function CommandPalette({
  onOpenTool,
}: {
  onOpenTool: (tool: UtilityTool) => void;
}) {
  const dispatch = useStoreDispatch();
  const state = useStoreSelector(
    (current) => ({
      chatMetadata: current.chatMetadata,
      isOpen: current.commandPaletteOpen,
      sessionOrder: current.sessionOrder,
      sessions: current.sessions,
    }),
    shallowEqual,
  );
  const metadata: Partial<ChatMetadataMap> = state.chatMetadata;
  const teammates = useTeammates((all) => all.teammates);
  const [query, setQuery] = useState('');
  const trimmed = query.trim();
  // A touch device has no keyboard to press the shortcuts with.
  const { touch } = useViewportLayout();
  const [timeRange, setTimeRange] = useState(readSidebarSearchTimeRange);
  // Held until the range changes, so that a hover does not search again.
  const minTs = useMemo(() => sidebarSearchMinTs(timeRange, Date.now()), [timeRange]);
  const {
    lookup,
    pending: isLookingUp,
    candidates,
    message: lookupMessage,
  } = useNativeSessionLookup(trimmed);
  const { pending, contentResults, searchUnavailable, indexingIncomplete } =
    useSidebarContentSearch(lookup?.nativeSessionId ?? query, lookup ? undefined : minTs);
  const commands = usePaletteCommands(onOpenTool);

  const chats = useMemo<ChatEntry[]>(() => {
    const needle = trimmed.toLowerCase();
    // The conversation of a teammate that was deleted has no page to open.
    const isGone = (s: SessionSummary) =>
      s.teammate?.own === true && !teammates.some(({ id }) => id === s.teammate?.id);
    const sessions = state.sessionOrder
      .map((id) => state.sessions[id])
      .filter((s): s is SessionSummary => Boolean(s))
      .filter(
        (s) =>
          (isListedChat(s) || (needle && teammateOf(s) && !isSideChat(s) && !isGone(s))) &&
          !isChatHidden(state.chatMetadata[s.appSessionId]),
      )
      .map((s) => {
        const title = chatDisplayTitle(s, state.chatMetadata[s.appSessionId]);
        return title === s.title ? s : { ...s, title };
      })
      .sort((a, b) => b.updatedAt - a.updatedAt);
    if (!needle) {
      return sessions.slice(0, RECENT_CHATS).map((session) => ({ session, matches: [] }));
    }
    const named: ChatEntry[] = [];
    const found: ChatEntry[] = [];
    for (const session of sessions) {
      const matches = contentResults.get(session.appSessionId) ?? [];
      if (lookup && isNamedBy(session, lookup)) {
        named.push({ session, matches, isNamed: true });
        continue;
      }
      const isInRange = minTs === undefined || session.updatedAt >= minTs;
      const isHit =
        matches.length > 0 ||
        (isInRange &&
          (session.title.toLowerCase().includes(needle) ||
            (session.teammate?.name.toLowerCase().includes(needle) ?? false) ||
            chatMatchesPullRequest(state.chatMetadata[session.appSessionId], needle)));
      if (isHit) found.push({ session, matches });
    }
    return [...named, ...found].slice(0, MAX_CHATS);
  }, [
    trimmed,
    lookup,
    minTs,
    state.sessionOrder,
    state.sessions,
    state.chatMetadata,
    contentResults,
    teammates,
  ]);
  const isChatNamed = chats.some((chat) => chat.isNamed);
  const imports = useMemo(
    () =>
      candidates.filter(
        ({ existingAppSessionId: id }) =>
          !id || !chats.some(({ session }) => session.appSessionId === id),
      ),
    [candidates, chats],
  );

  // Typing a command's name puts it on top, where Enter runs it. Otherwise
  // chats lead, so Enter opens the best match.
  const { found, named } = useMemo(() => matchCommands(commands, trimmed), [commands, trimmed]);
  const entries = useMemo<Entry[]>(
    () => [
      ...(named ? found : []),
      ...(isChatNamed ? [...chats, ...imports] : [...imports, ...chats]),
      ...(named ? [] : found),
    ],
    [named, found, isChatNamed, chats, imports],
  );

  const close = () => {
    dispatch({ type: 'CLOSE_COMMAND_PALETTE' });
  };

  const { importingKey, startImport } = useNativeSessionImport(state.isOpen, close);

  const openChat = (appSessionId: string) => {
    close();
    dispatch({ type: 'SET_ACTIVE_SESSION', id: appSessionId });
  };

  const choose = (entry: Entry) => {
    if ('run' in entry) {
      close();
      entry.run();
    } else if ('session' in entry) {
      openChat(entry.session.appSessionId);
    } else if (entry.existingAppSessionId && entry.existingAppSessionId in state.sessions) {
      openChat(entry.existingAppSessionId);
    } else {
      startImport(entry);
    }
  };

  const changeTimeRange = (range: SidebarSearchTimeRange) => {
    setTimeRange(range);
    writeSidebarSearchTimeRange(range);
  };

  const { selected, selectedRowRef, setSelected, handleKeyDown, handleWheel } =
    usePaletteNavigation({
      query: `${timeRange}:${query}`,
      entries,
      keyOf: entryKey,
      onEnter: choose,
      onClose: close,
    });

  const now = Date.now();
  const notice = sidebarSearchNotice({
    queryLength: trimmed.length,
    pending: pending || isLookingUp,
    // Neither has a bearing on finding a session by its ID.
    searchUnavailable: searchUnavailable && !lookup,
    indexingIncomplete: indexingIncomplete && !lookup,
    entryCount: chats.length + imports.length,
  });
  const wider =
    trimmed && !lookup && !pending && chats.length === 0
      ? nextWiderSearchTimeRange(timeRange)
      : null;
  const noticeRow = (layout: 'empty' | 'inline') =>
    notice && (
      <SidebarSearchNotice
        kind={notice}
        layout={layout}
        emptyMessage={lookupMessage ?? sidebarSearchEmptyMessage(timeRange, trimmed.length > 0)}
        action={
          wider
            ? {
                label: wider.label,
                onClick: () => {
                  changeTimeRange(wider.range);
                },
              }
            : undefined
        }
      />
    );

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
          trailing={!touch && entry.shortcut && <Kbd>{entry.shortcut}</Kbd>}
        />
      );
    }
    if (!('session' in entry)) {
      const key = entryKey(entry);
      return (
        <ImportSessionRow
          key={key}
          {...shared}
          candidate={entry}
          now={now}
          busy={importingKey === key}
          disabled={importingKey !== null && importingKey !== key}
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
          <span
            role="img"
            aria-label={`${session.teammate?.name ?? PROVIDER_LABELS[session.provider]} chat`}
          >
            {session.teammate ? (
              <TeammateFace look={session.teammate.look} size={22} />
            ) : (
              <ModelIcon provider={PROVIDER_MARKS[session.provider]} size={14} />
            )}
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
  const importGroup = imports.length > 0 && (
    <PaletteGroup name="On this computer">{imports.map(row)}</PaletteGroup>
  );
  const selectedEntry = entries.at(selected);
  const isImport =
    selectedEntry && 'nativeSessionId' in selectedEntry && !selectedEntry.existingAppSessionId;

  return (
    <PaletteShell
      onClose={close}
      query={query}
      onQueryChange={setQuery}
      onKeyDown={handleKeyDown}
      onResultsWheel={handleWheel}
      placeholder="Search chats, paste a session ID, or run a command…"
      inputAriaLabel="Command palette: Search chats, messages, PRs, or paste a session ID"
      enterHint={isImport ? 'Import' : 'Select'}
      footerRight={
        lookup
          ? 'Session ID'
          : trimmed
            ? 'Titles, messages, and linked PRs'
            : 'Try a PR number, URL, or session ID'
      }
      toolbar={
        <SegmentedControl
          label="Search time range"
          size="sm"
          options={SIDEBAR_SEARCH_TIME_RANGES}
          value={lookup ? 'all' : timeRange}
          onChange={changeTimeRange}
          // A session ID finds its session whatever its age.
          disabled={lookup !== null}
        />
      }
    >
      {entries.length === 0 && notice ? (
        noticeRow('empty')
      ) : (
        <>
          {named && commandGroup}
          {!isChatNamed && importGroup}
          {(chats.length > 0 || (trimmed && imports.length === 0)) && (
            <PaletteGroup name={trimmed ? 'Chats' : 'Recent chats'}>
              {/* It stands where the chats will, so the rows below stay put. */}
              {noticeRow('inline')}
              {chats.map(row)}
            </PaletteGroup>
          )}
          {isChatNamed && importGroup}
          {!named && commandGroup}
        </>
      )}
    </PaletteShell>
  );
}
