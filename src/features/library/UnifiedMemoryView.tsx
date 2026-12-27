import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type SyntheticEvent,
} from 'react';
import { ArrowUp, Memory, Download, Lock, Pencil, Plus, Search, Trash, X } from '@droidex/icons';
import type {
  LibrarySnapshot,
  LibraryUserProfile,
  MemoryEntry,
  MemoryGroupTarget,
  MemoryKind,
  MemorySuggestion,
  MemoryScope,
} from '@droidex/protocol';
import { Button } from '../../components/ui/Button';
import { EmptyState } from '../../components/ui/EmptyState';
import { Input } from '../../components/ui/Field';
import { SectionHeader } from '../../components/ui/SectionHeader';
import { Tooltip } from '../../components/ui/Tooltip';
import { rowFill } from '../../components/ui/Row';
import { AgentMemoryChanges } from './AgentMemoryChanges';
import { searchLibraryMemories } from './libraryClient';
import { MemorySuggestions } from './MemorySuggestions';
import { MemoryTidyButton } from './MemoryTidy';
import {
  buildMemorySearchIndex,
  formatMemoryUpdatedShort,
  groupBuiltMemories,
  recentAgentChanges,
  type MemoryAreaGroup,
  type MemoryTopicGroup,
} from './memoryGrouping';
import { UnifiedMemoryDetail, type MemoryDetailSelection } from './UnifiedMemoryDetail';

export interface QuickMemoryInput {
  scope: MemoryScope;
  kind: MemoryKind;
  text: string;
  topics: string[];
  personal: boolean;
  workspaceKey?: string;
  workspaceLabel?: string;
  projectId?: string;
  projectTitle?: string;
}

type ComposerTarget =
  | { kind: 'preference' }
  | { kind: 'profile' }
  | { kind: 'topic'; key: string; title: string }
  | {
      kind: 'area';
      areaKind: 'workspace' | 'team';
      title: string;
      workspaceKey?: string;
      workspaceLabel?: string;
      projectId?: string;
      projectTitle?: string;
    };

interface UnifiedMemoryViewProps {
  memories: readonly MemoryEntry[];
  suggestions: readonly MemorySuggestion[];
  totalActiveCount?: number;
  totalRetiredCount?: number;
  profile: LibraryUserProfile;
  busyId: string | null;
  backLabel?: string;
  onDetailChange?: (isDetailOpen: boolean) => void;
  onUpdateProfile: (patch: {
    preferredName?: string;
    howToAddress?: string;
    timezone?: string;
    roleTitle?: string;
    workingStyle?: string;
  }) => Promise<boolean>;
  onSnapshot: (snapshot: LibrarySnapshot) => void;
  onQuickCreateMemory: (draft: QuickMemoryInput) => Promise<boolean>;
  onAddMemory: () => void;
  onEditMemory: (entry: MemoryEntry) => void;
  onToggleRetire: (entry: MemoryEntry) => Promise<void>;
  onUndoAgentChange: (id: string) => Promise<void>;
  onAnswerSuggestion: (id: string, accept: boolean) => Promise<void>;
  onDeleteMemory: (id: string) => Promise<void>;
  onDeleteGroup: (target: MemoryGroupTarget, label: string) => Promise<boolean>;
  onOpenImport?: () => void;
}

export function UnifiedMemoryView({
  memories,
  suggestions,
  totalActiveCount,
  totalRetiredCount,
  profile,
  busyId,
  backLabel = 'Memory',
  onDetailChange,
  onSnapshot,
  onUpdateProfile,
  onQuickCreateMemory,
  onAddMemory,
  onEditMemory,
  onToggleRetire,
  onUndoAgentChange,
  onAnswerSuggestion,
  onDeleteMemory,
  onDeleteGroup,
  onOpenImport,
}: UnifiedMemoryViewProps) {
  const [selection, setSelection] = useState<MemoryDetailSelection | null>(null);
  const [query, setQuery] = useState('');
  const [showRetired, setShowRetired] = useState(false);
  const [deletingGroupKey, setDeletingGroupKey] = useState<string | null>(null);

  // Floating corner mini-composer state
  const [composerOpen, setComposerOpen] = useState(false);
  const [composerTarget, setComposerTarget] = useState<ComposerTarget | null>(null);
  const [quickText, setQuickText] = useState('');
  const [submittingQuick, setSubmittingQuick] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  const openDetail = (next: MemoryDetailSelection | null) => {
    setSelection(next);
    setComposerTarget(null);
    onDetailChange?.(next !== null);
  };

  const { localActiveCount, localRetiredCount } = useMemo(() => {
    let active = 0;
    let retired = 0;
    for (const item of memories) {
      if (item.status === 'active') active += 1;
      else retired += 1;
    }
    return { localActiveCount: active, localRetiredCount: retired };
  }, [memories]);

  const activeCount = Math.max(localActiveCount, totalActiveCount ?? 0);
  const retiredCount = Math.max(localRetiredCount, totalRetiredCount ?? 0);
  const isCapped = activeCount + retiredCount > memories.length;
  const needsRemote =
    (query.trim() !== '' && isCapped) || (showRetired && retiredCount > localRetiredCount);

  const [remoteMemories, setRemoteMemories] = useState<MemoryEntry[] | null>(null);
  const searchSeqRef = useRef(0);

  useEffect(() => {
    if (!needsRemote) {
      searchSeqRef.current += 1;
      setRemoteMemories(null);
      return;
    }
    const seq = ++searchSeqRef.current;
    const delayMs = query.trim() ? 150 : 0;
    const timer = window.setTimeout(() => {
      void searchLibraryMemories({
        ...(query.trim() ? { query: query.trim() } : {}),
        ...(showRetired ? { includeRetired: true } : {}),
      })
        .then((rows) => {
          if (searchSeqRef.current === seq) setRemoteMemories(rows);
        })
        .catch(() => {
          if (searchSeqRef.current === seq) setRemoteMemories(null);
        });
    }, delayMs);
    return () => {
      window.clearTimeout(timer);
    };
  }, [memories, needsRemote, query, showRetired]);

  const effectiveMemories = useMemo(() => {
    if (!remoteMemories || !needsRemote) return memories;
    const merged = new Map<string, MemoryEntry>();
    for (const item of memories) merged.set(item.id, item);
    for (const item of remoteMemories) {
      if (!merged.has(item.id)) merged.set(item.id, item);
    }
    return [...merged.values()];
  }, [memories, needsRemote, remoteMemories]);

  const memorySearchIndex = useMemo(
    () => buildMemorySearchIndex(effectiveMemories),
    [effectiveMemories],
  );

  const grouped = useMemo(
    () =>
      groupBuiltMemories(effectiveMemories, profile, {
        includeRetired: showRetired,
        query,
        searchIndex: memorySearchIndex,
      }),
    [effectiveMemories, profile, showRetired, query, memorySearchIndex],
  );

  const agentChanges = useMemo(
    () => recentAgentChanges(effectiveMemories, Date.now()),
    [effectiveMemories],
  );

  const activeTopic: MemoryTopicGroup | null =
    selection?.kind === 'topic'
      ? (grouped.topics.find((item) => item.key === selection.key) ?? null)
      : null;

  const activeArea: MemoryAreaGroup | null =
    selection?.kind === 'area'
      ? (grouped.areas.find((item) => item.key === selection.key) ?? null)
      : null;

  const defaultTarget: ComposerTarget =
    selection?.kind === 'profile'
      ? { kind: 'profile' }
      : selection?.kind === 'topic' && activeTopic
        ? { kind: 'topic', key: activeTopic.key, title: activeTopic.title }
        : selection?.kind === 'area' && activeArea
          ? {
              kind: 'area',
              areaKind: activeArea.kind,
              title: activeArea.title,
              workspaceKey: activeArea.workspaceKey,
              workspaceLabel: activeArea.workspaceLabel,
              projectId: activeArea.projectId,
              projectTitle: activeArea.projectTitle,
            }
          : { kind: 'preference' };

  const effectiveTarget = composerTarget ?? defaultTarget;
  const effectiveTargetKey =
    effectiveTarget.kind === 'topic'
      ? `topic:${effectiveTarget.key}`
      : effectiveTarget.kind === 'area'
        ? `area:${effectiveTarget.areaKind}:${effectiveTarget.projectId ?? effectiveTarget.workspaceKey ?? effectiveTarget.title}`
        : effectiveTarget.kind;

  useEffect(() => {
    if (!composerOpen) return;
    const frame = window.requestAnimationFrame(() => {
      textareaRef.current?.focus();
    });
    return () => {
      window.cancelAnimationFrame(frame);
    };
  }, [composerOpen, effectiveTargetKey]);

  const openComposerFor = (target?: ComposerTarget) => {
    setComposerTarget(target ?? null);
    setComposerOpen(true);
  };

  const targetLabel =
    effectiveTarget.kind === 'profile'
      ? 'Profile'
      : effectiveTarget.kind === 'topic'
        ? effectiveTarget.title
        : effectiveTarget.kind === 'area'
          ? effectiveTarget.title
          : 'Preference';

  const targetPlaceholder =
    effectiveTarget.kind === 'profile'
      ? 'Save a personal fact (kept private from session headers)…'
      : effectiveTarget.kind === 'topic'
        ? `Add a rule or preference for ${effectiveTarget.title}…`
        : effectiveTarget.kind === 'area'
          ? `Add a note for ${effectiveTarget.title}…`
          : 'Tell DROIDEX what to remember or change…';

  const submitQuickMemory = async () => {
    const trimmed = quickText.trim();
    if (!trimmed || submittingQuick) return;
    setSubmittingQuick(true);
    try {
      const draft: QuickMemoryInput =
        effectiveTarget.kind === 'profile'
          ? { scope: 'profile', kind: 'profile', text: trimmed, topics: [], personal: true }
          : effectiveTarget.kind === 'topic'
            ? {
                scope: 'preference',
                kind: 'rule',
                text: trimmed,
                topics: [effectiveTarget.key],
                personal: false,
              }
            : effectiveTarget.kind === 'area'
              ? {
                  scope: effectiveTarget.areaKind,
                  kind: 'fact',
                  text: trimmed,
                  topics: [],
                  personal: false,
                  workspaceKey: effectiveTarget.workspaceKey,
                  workspaceLabel: effectiveTarget.workspaceLabel,
                  projectId: effectiveTarget.projectId,
                  projectTitle: effectiveTarget.projectTitle,
                }
              : { scope: 'preference', kind: 'rule', text: trimmed, topics: [], personal: false };
      if (!(await onQuickCreateMemory(draft))) return;
      setQuickText('');
      setComposerOpen(false);
    } finally {
      setSubmittingQuick(false);
    }
  };

  const handleQuickSubmit = (event: SyntheticEvent<HTMLFormElement>) => {
    event.preventDefault();
    void submitQuickMemory();
  };

  const handleComposerKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      setComposerOpen(false);
      return;
    }
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      void submitQuickMemory();
    }
  };

  const handleInlineDeleteGroup = async (key: string, target: MemoryGroupTarget, title: string) => {
    setDeletingGroupKey(key);
    try {
      await onDeleteGroup(target, title);
    } finally {
      setDeletingGroupKey(null);
    }
  };

  const hasProfileInfo = Boolean(
    profile.preferredName.trim() ||
    profile.roleTitle.trim() ||
    profile.workingStyle.trim() ||
    profile.timezone.trim(),
  );
  const showEmptyPrompt =
    activeCount === 0 &&
    !hasProfileInfo &&
    suggestions.length === 0 &&
    !query.trim() &&
    !showRetired;

  return (
    <div className="space-y-6">
      {selection ? (
        <UnifiedMemoryDetail
          selection={selection}
          profile={profile}
          profileEntries={grouped.profileEntries}
          profileUpdatedAt={grouped.profileUpdatedAt}
          generalPreferenceEntries={grouped.generalPreferenceEntries}
          preferencesUpdatedAt={grouped.preferencesUpdatedAt}
          topic={activeTopic}
          area={activeArea}
          backLabel={backLabel}
          busyId={busyId}
          onBack={() => {
            openDetail(null);
          }}
          onUpdateProfile={onUpdateProfile}
          onAddMemory={onAddMemory}
          onEditMemory={onEditMemory}
          onToggleRetire={onToggleRetire}
          onDeleteMemory={onDeleteMemory}
          onDeleteGroup={onDeleteGroup}
        />
      ) : (
        <>
          {/* Filter row when memories exist */}
          {(activeCount > 0 || retiredCount > 0 || query.length > 0) && (
            <div className="flex flex-wrap items-center gap-2">
              <div className="min-w-52 flex-1">
                <Input
                  variant="compact"
                  aria-label="Search memory"
                  value={query}
                  onChange={(event) => {
                    setQuery(event.target.value);
                  }}
                  placeholder="Search rules, topics, workspaces…"
                  leading={<Search className="mr-2 size-icon-sm" aria-hidden="true" />}
                  actions={
                    query ? (
                      <Tooltip label="Clear search" placement="top">
                        <Button
                          variant="ghost"
                          size="sm"
                          icon={X}
                          aria-label="Clear search"
                          onClick={() => {
                            setQuery('');
                          }}
                        />
                      </Tooltip>
                    ) : undefined
                  }
                />
              </div>
              <MemoryTidyButton memories={memories} onSnapshot={onSnapshot} />
              {retiredCount > 0 && (
                <Tooltip
                  label={showRetired ? 'Hide retired memories' : 'Show retired memories'}
                  placement="top"
                >
                  <Button
                    variant="ghost"
                    size="sm"
                    aria-pressed={showRetired}
                    onClick={() => {
                      setShowRetired((prev) => !prev);
                    }}
                  >
                    {showRetired ? 'Hide retired' : `Retired (${String(retiredCount)})`}
                  </Button>
                </Tooltip>
              )}
            </div>
          )}

          {showEmptyPrompt ? (
            <EmptyState
              icon={Memory}
              title="No shared memories yet"
              description="Add a preference or import existing rules to share them across agents."
            >
              {onOpenImport && (
                <div className="flex items-center gap-2">
                  <Button variant="primary" icon={Plus} onClick={onAddMemory}>
                    Add memory
                  </Button>
                  <Button variant="secondary" icon={Download} onClick={onOpenImport}>
                    Import from harnesses
                  </Button>
                </div>
              )}
            </EmptyState>
          ) : (
            <div className="space-y-6">
              {!query.trim() && (
                <>
                  <MemorySuggestions suggestions={suggestions} onAnswer={onAnswerSuggestion} />
                  <AgentMemoryChanges groups={agentChanges} onUndo={onUndoAgentChange} />
                </>
              )}

              {/* You */}
              {!query.trim() && (
                <MemoryGroupSection title="You">
                  <MemorySummaryRow
                    title="Preferences"
                    summary={grouped.preferencesSummary}
                    updatedAt={grouped.preferencesUpdatedAt}
                    onOpen={() => {
                      openDetail({ kind: 'preferences' });
                    }}
                    onQuickAdd={() => {
                      openComposerFor({ kind: 'preference' });
                    }}
                  />
                  <MemorySummaryRow
                    title="Profile"
                    summary={grouped.profileSummary}
                    updatedAt={grouped.profileUpdatedAt}
                    onOpen={() => {
                      openDetail({ kind: 'profile' });
                    }}
                    onQuickAdd={() => {
                      openComposerFor({ kind: 'profile' });
                    }}
                  />
                </MemoryGroupSection>
              )}

              {/* Topics */}
              {grouped.topics.length > 0 && (
                <MemoryGroupSection title="Topics">
                  {grouped.topics.map((topic) => (
                    <MemorySummaryRow
                      key={topic.key}
                      title={topic.title}
                      summary={topic.summary}
                      updatedAt={topic.updatedAt}
                      deleting={deletingGroupKey === topic.key}
                      onOpen={() => {
                        openDetail({ kind: 'topic', key: topic.key });
                      }}
                      onQuickAdd={() => {
                        openComposerFor({ kind: 'topic', key: topic.key, title: topic.title });
                      }}
                      onDelete={() => {
                        void handleInlineDeleteGroup(
                          topic.key,
                          { kind: 'topic', topicKey: topic.key },
                          topic.title,
                        );
                      }}
                    />
                  ))}
                </MemoryGroupSection>
              )}

              {/* Areas (Workspaces & Teams) */}
              {grouped.areas.length > 0 && (
                <MemoryGroupSection title="Areas">
                  {grouped.areas.map((area) => (
                    <MemorySummaryRow
                      key={area.key}
                      title={area.title}
                      summary={area.summary}
                      updatedAt={area.updatedAt}
                      deleting={deletingGroupKey === area.key}
                      onOpen={() => {
                        openDetail({ kind: 'area', key: area.key });
                      }}
                      onQuickAdd={() => {
                        openComposerFor({
                          kind: 'area',
                          areaKind: area.kind,
                          title: area.title,
                          workspaceKey: area.workspaceKey,
                          workspaceLabel: area.workspaceLabel,
                          projectId: area.projectId,
                          projectTitle: area.projectTitle,
                        });
                      }}
                      onDelete={() => {
                        void handleInlineDeleteGroup(
                          area.key,
                          {
                            kind: 'area',
                            scope: area.kind,
                            workspaceKey: area.workspaceKey,
                            workspaceLabel: area.workspaceLabel,
                            projectId: area.projectId,
                            projectTitle: area.projectTitle,
                          },
                          area.title,
                        );
                      }}
                    />
                  ))}
                </MemoryGroupSection>
              )}

              {/* Search zero-match fallback */}
              {query.trim() &&
                grouped.topics.length === 0 &&
                grouped.areas.length === 0 &&
                grouped.generalPreferenceEntries.length === 0 &&
                grouped.profileEntries.length === 0 && (
                  <EmptyState
                    icon={Search}
                    title="No matching memories"
                    description={`Nothing in memory matches “${query.trim()}”.`}
                  >
                    <Button
                      variant="secondary"
                      onClick={() => {
                        setQuery('');
                      }}
                    >
                      Clear search
                    </Button>
                  </EmptyState>
                )}

              {/* Search hits that belong to Preferences / Profile */}
              {query.trim() &&
                (grouped.generalPreferenceEntries.length > 0 ||
                  grouped.profileEntries.length > 0) && (
                  <MemoryGroupSection title="You">
                    {grouped.generalPreferenceEntries.length > 0 && (
                      <MemorySummaryRow
                        title="Preferences"
                        summary={grouped.generalPreferenceEntries[0].text}
                        updatedAt={grouped.preferencesUpdatedAt}
                        onOpen={() => {
                          openDetail({ kind: 'preferences' });
                        }}
                        onQuickAdd={() => {
                          openComposerFor({ kind: 'preference' });
                        }}
                      />
                    )}
                    {grouped.profileEntries.length > 0 && (
                      <MemorySummaryRow
                        title="Profile"
                        summary={grouped.profileEntries[0].text}
                        updatedAt={grouped.profileUpdatedAt}
                        onOpen={() => {
                          openDetail({ kind: 'profile' });
                        }}
                        onQuickAdd={() => {
                          openComposerFor({ kind: 'profile' });
                        }}
                      />
                    )}
                  </MemoryGroupSection>
                )}
            </div>
          )}
        </>
      )}

      {/* Compact floating corner mini-composer so the page stays uncluttered */}
      <div className="fixed bottom-5 right-6 z-30">
        {composerOpen ? (
          <form
            onSubmit={handleQuickSubmit}
            className="w-96 max-w-full rounded-2xl bg-surface p-3 shadow-xl"
          >
            <div className="mb-2 flex items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-1.5">
                {effectiveTarget.kind === 'preference' || effectiveTarget.kind === 'profile' ? (
                  <Tooltip
                    label={
                      effectiveTarget.kind === 'preference'
                        ? 'Saves as a standing preference · Click for private Profile'
                        : 'Saves as a private Profile fact · Click for Preference'
                    }
                    placement="top"
                  >
                    <button
                      type="button"
                      onClick={() => {
                        setComposerTarget({
                          kind: effectiveTarget.kind === 'preference' ? 'profile' : 'preference',
                        });
                      }}
                      className="inline-flex h-6 cursor-pointer items-center gap-1.5 rounded-md bg-elevated px-2 text-caption font-medium text-secondary transition-colors duration-150 hover:bg-hover hover:text-primary"
                    >
                      {effectiveTarget.kind === 'profile' && (
                        <Lock className="size-icon-xs text-muted" aria-hidden="true" />
                      )}
                      <span>{targetLabel}</span>
                    </button>
                  </Tooltip>
                ) : (
                  <span className="inline-flex h-6 items-center gap-1.5 rounded-md bg-elevated px-2 text-caption font-medium text-secondary">
                    <span className="max-w-44 truncate">{targetLabel}</span>
                    {!selection && (
                      <button
                        type="button"
                        aria-label="Reset target to Preference"
                        onClick={() => {
                          setComposerTarget({ kind: 'preference' });
                        }}
                        className="cursor-pointer text-muted transition-colors hover:text-primary"
                      >
                        <X className="size-3" aria-hidden="true" />
                      </button>
                    )}
                  </span>
                )}
              </div>
              <Tooltip label="Close" placement="top">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  icon={X}
                  aria-label="Close quick memory composer"
                  onClick={() => {
                    setComposerOpen(false);
                  }}
                />
              </Tooltip>
            </div>

            <textarea
              ref={textareaRef}
              rows={3}
              value={quickText}
              onChange={(event) => {
                setQuickText(event.target.value);
              }}
              onKeyDown={handleComposerKeyDown}
              placeholder={targetPlaceholder}
              aria-label="Add or update memory"
              disabled={submittingQuick}
              className="w-full resize-none rounded-lg bg-field px-3 py-2 text-body text-primary placeholder:text-muted focus:outline-none"
            />

            <div className="mt-2.5 flex items-center justify-between gap-2">
              <span className="text-caption text-muted">Enter to save · Esc to close</span>
              <Tooltip label="Save to memory" placement="top">
                <Button
                  type="submit"
                  variant="primary"
                  size="sm"
                  shape="round"
                  icon={ArrowUp}
                  aria-label="Save to memory"
                  loading={submittingQuick}
                  disabled={!quickText.trim() || submittingQuick}
                />
              </Tooltip>
            </div>
          </form>
        ) : (
          <Tooltip label="Tell DROIDEX what to remember or change" placement="left">
            <button
              type="button"
              onClick={() => {
                openComposerFor();
              }}
              className="inline-flex cursor-pointer items-center gap-2 rounded-full bg-elevated px-3.5 py-2 text-label text-secondary shadow-lg transition-colors duration-150 hover:bg-hover hover:text-primary"
            >
              <Memory className="size-icon-sm text-primary" aria-hidden="true" />
              <span>Quick memory</span>
            </button>
          </Tooltip>
        )}
      </div>
    </div>
  );
}

function MemoryGroupSection({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section>
      <SectionHeader title={title} />
      {/* The rows' inset hangs, so their text starts on the edge the page shares. */}
      <div className="-mx-3">{children}</div>
    </section>
  );
}

function MemorySummaryRow({
  title,
  summary,
  updatedAt,
  deleting = false,
  onOpen,
  onQuickAdd,
  onDelete,
}: {
  title: string;
  summary: string;
  updatedAt: number;
  deleting?: boolean;
  onOpen: () => void;
  onQuickAdd?: () => void;
  onDelete?: () => void;
}) {
  return (
    // Fixed row height + opacity-only crossfade in the right slot prevent hover reflow flicker.
    <div className={`group flex h-11 items-center gap-3 px-3 ${rowFill(false)}`}>
      <button
        type="button"
        onClick={onOpen}
        className="flex h-full min-w-0 flex-1 cursor-pointer items-center gap-4 text-left focus-visible:outline-none"
      >
        <span className="w-36 shrink-0 truncate text-body-strong text-primary">{title}</span>
        <span className="min-w-0 flex-1 truncate text-body text-muted">{summary}</span>
      </button>
      <div className="relative flex h-7 w-36 shrink-0 items-center justify-end">
        <span className="pointer-events-none truncate text-caption tabular-nums text-muted opacity-0 transition-opacity duration-150 ease-out can-hover:opacity-100 can-hover:group-focus-within:opacity-0 can-hover:group-hover:opacity-0">
          {formatMemoryUpdatedShort(updatedAt)}
        </span>
        <div className="can-hover:pointer-events-none absolute inset-y-0 right-0 flex items-center gap-0.5 can-hover:opacity-0 transition-opacity duration-150 ease-out group-focus-within:pointer-events-auto group-focus-within:opacity-100 group-hover:pointer-events-auto group-hover:opacity-100">
          {onQuickAdd && (
            <Tooltip label={`Add to ${title}`} placement="top">
              <Button
                variant="ghost"
                size="sm"
                icon={Plus}
                aria-label={`Add to ${title}`}
                onClick={onQuickAdd}
              />
            </Tooltip>
          )}
          <Tooltip label={`Open ${title}`} placement="top">
            <Button
              variant="ghost"
              size="sm"
              icon={Pencil}
              aria-label={`Edit ${title}`}
              onClick={onOpen}
            />
          </Tooltip>
          {onDelete && (
            <Tooltip label={`Delete ${title}`} placement="top">
              <Button
                variant="ghost"
                size="sm"
                icon={Trash}
                aria-label={`Delete ${title}`}
                loading={deleting}
                disabled={deleting}
                onClick={onDelete}
              />
            </Tooltip>
          )}
        </div>
      </div>
    </div>
  );
}
