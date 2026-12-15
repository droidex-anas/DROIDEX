import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent } from 'react';
import { flushSync } from 'react-dom';
import {
  ArrowLeft,
  ChevronDown,
  Download,
  FileText,
  DesignCanvas,
  Plus,
  RefreshCw,
  Table,
  Upload,
} from '@droidex/icons';
import type {
  ArtifactKind,
  ArtifactRecord,
  MemoryEntry,
  ProjectView,
  ProviderKind,
} from '@droidex/protocol';
import type { WorkspaceScope } from '../../lib/workspaces';
import { useOpenCanvas } from '../canvas/useOpenCanvas';
import { CountBadge } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { Menu } from '../../components/ui/Menu';
import { Page, PageHeader } from '../../components/ui/Page';
import { SegmentedControl } from '../../components/ui/SegmentedControl';
import { Tooltip } from '../../components/ui/Tooltip';
import { toast } from '../../lib/toast';
import {
  createLibraryArtifact,
  deleteLibraryArtifact,
  readLibraryArtifact,
  runLibraryBackfill,
  updateLibraryArtifact,
} from './libraryClient';
import { useLibrary } from './useLibrary';
import { useMemoryActions } from './useMemoryActions';
import { ArtifactsSection } from './ArtifactsSection';
import { ArtifactWorkspaceView } from './ArtifactWorkspaceView';
import { HeaderAndHarnessesPanel, PersonalReadLog } from './MemoryHeaderHarnesses';
import { UnifiedMemoryView } from './UnifiedMemoryView';
import { MemoryEditorDialog } from './MemoryEditorDialog';
import { MemoryImportDialog } from './MemoryImportDialog';

type LibraryTab = 'memory' | 'artifacts' | 'changes';

interface LibraryViewProps {
  projects: readonly ProjectView[];
  workspaceScopes: readonly WorkspaceScope[];
  defaultProvider?: ProviderKind;
  defaultModelId?: string;
  defaultCwd?: string;
  initialTab?: LibraryTab | null;
  initialArtifactId?: string | null;
  openImportOnMount?: boolean;
  resetOpenArtifact?: boolean;
  onInitialRequestHandled?: () => void;
  onAddArtifactToChat: (artifact: ArtifactRecord, content?: string) => void;
  onOpenSession?: (sessionId: string) => void;
}

function inferUploadedKind(fileName: string, mimeType: string): ArtifactKind {
  const lower = fileName.toLowerCase();
  if (lower.endsWith('.csv') || lower.endsWith('.tsv') || mimeType === 'text/csv') return 'table';
  if (lower.endsWith('.md') || lower.endsWith('.markdown') || lower.endsWith('.txt')) return 'doc';
  return 'file';
}

export function LibraryView({
  projects,
  workspaceScopes,
  defaultProvider,
  defaultModelId,
  defaultCwd,
  initialTab,
  initialArtifactId,
  openImportOnMount = false,
  resetOpenArtifact = false,
  onInitialRequestHandled,
  onAddArtifactToChat,
  onOpenSession,
}: LibraryViewProps) {
  const { snapshot, loading, error, refresh, setSnapshot, objectUrl } = useLibrary();
  const { startCanvasChat } = useOpenCanvas();
  const newBtnRef = useRef<HTMLButtonElement>(null);
  const uploadInputRef = useRef<HTMLInputElement>(null);

  const scrollRef = useRef<HTMLDivElement>(null);
  const [memoryPanel, setMemoryPanel] = useState<'personal' | 'settings' | null>(null);
  const [tab, setTab] = useState<LibraryTab>(initialTab ?? 'artifacts');
  const [openArtifactId, setOpenArtifactId] = useState<string | null>(initialArtifactId ?? null);
  const [newMenuOpen, setNewMenuOpen] = useState(false);
  const [creatingArtifact, setCreatingArtifact] = useState(false);
  const [memoryEditorEntry, setMemoryEditorEntry] = useState<MemoryEntry | 'new' | null>(null);
  const [importOpen, setImportOpen] = useState(openImportOnMount);
  const [syncingWorkspace, setSyncingWorkspace] = useState(false);
  const {
    busyId,
    savingDialog,
    handleUpdateProfile,
    handleQuickCreateMemory,
    handleSaveMemory: saveMemory,
    handleToggleRetire,
    handleUndoAgentChange,
    handleDeleteMemory,
    handleDeleteGroup,
    handleToggleHarnessOnly,
  } = useMemoryActions(snapshot, setSnapshot);

  // Retain the active ArtifactRecord across snapshot refreshes so an open Studio
  // never unmounts (and discards unsaved edits) if its artifact rolls past the cap.
  const [fallbackArtifact, setFallbackArtifact] = useState<ArtifactRecord | null>(null);
  const openArtifactIdRef = useRef<string | null>(openArtifactId);
  const openArtifactSessionRef = useRef(0);

  const selectOpenArtifact = useCallback((id: string | null, record?: ArtifactRecord | null) => {
    if (openArtifactIdRef.current !== id) {
      openArtifactIdRef.current = id;
      openArtifactSessionRef.current += 1;
    }
    setOpenArtifactId(id);
    if (record !== undefined) setFallbackArtifact(record);
    else if (id === null) setFallbackArtifact(null);
  }, []);

  useEffect(() => {
    if (initialTab || initialArtifactId || resetOpenArtifact || openImportOnMount) {
      setMemoryPanel(null);
      scrollRef.current?.scrollTo(0, 0);
    }
    if (initialTab) setTab(initialTab);
    if (initialArtifactId) {
      setTab('artifacts');
      selectOpenArtifact(initialArtifactId);
    } else if (resetOpenArtifact || initialTab || openImportOnMount) {
      if (resetOpenArtifact) setTab('artifacts');
      selectOpenArtifact(null);
    }
    if (openImportOnMount) {
      setTab('memory');
      setImportOpen(true);
    }
    if (initialTab || initialArtifactId || openImportOnMount || resetOpenArtifact) {
      onInitialRequestHandled?.();
    }
  }, [
    initialTab,
    initialArtifactId,
    openImportOnMount,
    resetOpenArtifact,
    onInitialRequestHandled,
    selectOpenArtifact,
  ]);

  const snapshotArtifact = useMemo(
    () => snapshot?.artifacts.find((item) => item.id === openArtifactId) ?? null,
    [snapshot?.artifacts, openArtifactId],
  );

  useEffect(() => {
    if (!openArtifactId) {
      setFallbackArtifact(null);
      return;
    }
    if (snapshotArtifact) {
      setFallbackArtifact(snapshotArtifact);
      return;
    }
    let cancelled = false;
    const targetId = openArtifactId;
    const targetSession = openArtifactSessionRef.current;
    void readLibraryArtifact(targetId)
      .then((res) => {
        if (
          !cancelled &&
          openArtifactIdRef.current === targetId &&
          openArtifactSessionRef.current === targetSession
        ) {
          // A folded repeat opens as the card it joined.
          if (res.artifact.id !== targetId) selectOpenArtifact(res.artifact.id, res.artifact);
          else setFallbackArtifact(res.artifact);
        }
      })
      .catch(() => {
        // Keep any already-retained artifact mounted so a transient read failure
        // cannot unmount an open Studio and discard an unsaved draft.
      });
    return () => {
      cancelled = true;
    };
  }, [openArtifactId, selectOpenArtifact, snapshotArtifact]);

  const openArtifact = openArtifactId
    ? (snapshotArtifact ?? (fallbackArtifact?.id === openArtifactId ? fallbackArtifact : null))
    : null;

  const {
    files,
    changes,
    localActiveFilesCount,
    localArchivedFilesCount,
    localActiveChangesCount,
    localArchivedChangesCount,
  } = useMemo(() => {
    const files: ArtifactRecord[] = [];
    const changes: ArtifactRecord[] = [];
    let localActiveFilesCount = 0;
    let localArchivedFilesCount = 0;
    let localActiveChangesCount = 0;
    let localArchivedChangesCount = 0;
    for (const item of snapshot?.artifacts ?? []) {
      if (item.kind === 'change') {
        changes.push(item);
        if (item.archived) localArchivedChangesCount += 1;
        else localActiveChangesCount += 1;
      } else {
        files.push(item);
        if (item.archived) localArchivedFilesCount += 1;
        else localActiveFilesCount += 1;
      }
    }
    return {
      files,
      changes,
      localActiveFilesCount,
      localArchivedFilesCount,
      localActiveChangesCount,
      localArchivedChangesCount,
    };
  }, [snapshot?.artifacts]);

  const localActiveMemoryCount = useMemo(() => {
    let count = 0;
    for (const item of snapshot?.memories ?? []) {
      if (item.status === 'active') count += 1;
    }
    return count;
  }, [snapshot?.memories]);

  const activeFilesCount = snapshot?.counts?.activeFiles ?? localActiveFilesCount;
  const archivedFilesCount = snapshot?.counts?.archivedFiles ?? localArchivedFilesCount;
  const totalFilesCount = activeFilesCount + archivedFilesCount;
  const activeChangesCount = snapshot?.counts?.activeChanges ?? localActiveChangesCount;
  const archivedChangesCount = snapshot?.counts?.archivedChanges ?? localArchivedChangesCount;
  const totalChangesCount = activeChangesCount + archivedChangesCount;
  const activeMemoryCount = snapshot?.counts?.activeMemories ?? localActiveMemoryCount;

  const sections: { value: LibraryTab; label: string; count: number }[] = [
    { value: 'artifacts', label: 'Artifacts', count: activeFilesCount },
    { value: 'memory', label: 'Memory', count: activeMemoryCount },
  ];
  if (totalChangesCount > 0 || tab === 'changes') {
    sections.push({ value: 'changes', label: 'Changes', count: activeChangesCount });
  }

  const handleQuickCreate = async (kind: 'doc' | 'table') => {
    setCreatingArtifact(true);
    try {
      const created = await createLibraryArtifact({
        title: kind === 'doc' ? 'Untitled' : 'Untitled sheet',
        kind,
        content: '',
      });
      await refresh();
      selectOpenArtifact(created.id, created);
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : 'Could not create artifact.');
    } finally {
      setCreatingArtifact(false);
    }
  };

  const handleUploadFile = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    setCreatingArtifact(true);
    try {
      const text = await file.text();
      const kind = inferUploadedKind(file.name, file.type);
      const cleanTitle = file.name.replace(/\.[^.]+$/, '') || file.name;
      const created = await createLibraryArtifact({
        title: cleanTitle,
        kind,
        content: text,
        mimeType: file.type || undefined,
      });
      await refresh();
      selectOpenArtifact(created.id, created);
      toast.success(`Added “${created.title}” to Library`);
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : 'Could not upload file.');
    } finally {
      setCreatingArtifact(false);
    }
  };

  const handleUpdateArtifact = async (patch: {
    id: string;
    title?: string;
    content?: string;
    tags?: string[];
    pinned?: boolean;
    archived?: boolean;
    note?: string;
    restoreVersion?: number;
  }) => {
    const startedId = openArtifactIdRef.current;
    const startedSession = openArtifactSessionRef.current;
    const next = await updateLibraryArtifact(patch);
    setSnapshot(next);
    if (
      patch.id === startedId &&
      openArtifactIdRef.current === patch.id &&
      openArtifactSessionRef.current === startedSession &&
      !next.artifacts.some((item) => item.id === patch.id)
    ) {
      const refreshed = await readLibraryArtifact(patch.id).catch(() => null);
      if (
        refreshed &&
        openArtifactIdRef.current === patch.id &&
        openArtifactSessionRef.current === startedSession
      ) {
        setFallbackArtifact(refreshed.artifact);
      }
    }
  };

  const handleDeleteArtifact = async (id: string) => {
    const next = await deleteLibraryArtifact(id);
    setSnapshot(next);
    if (openArtifactIdRef.current === id) {
      selectOpenArtifact(null);
    }
    toast.success('Artifact deleted');
  };

  const handleSyncWorkspace = async () => {
    setSyncingWorkspace(true);
    try {
      const outcome = await runLibraryBackfill();
      await refresh();
      const total = outcome.artifactsAdded + outcome.memoriesAdded;
      if (total > 0) {
        toast.success(
          `Synced ${String(outcome.artifactsAdded)} artifacts and ${String(outcome.memoriesAdded)} memories`,
        );
      } else {
        toast.info('Library is up to date with your workspace.');
      }
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : 'Could not sync workspace.');
    } finally {
      setSyncingWorkspace(false);
    }
  };

  const handleSaveMemory = (draft: Parameters<typeof saveMemory>[0]) =>
    saveMemory(draft, () => {
      setMemoryEditorEntry(null);
    });

  const sectionSwitch = (
    <SegmentedControl<LibraryTab>
      label="Library sections"
      size="md"
      value={tab}
      onChange={(next) => {
        // The switch moves between the filter bar and the Memory header, so
        // keyboard focus follows it to the new copy.
        const hadFocus = document.activeElement?.closest('[aria-label="Library sections"]');
        flushSync(() => {
          setTab(next);
          setMemoryPanel(null);
        });
        if (hadFocus) {
          document
            .querySelector<HTMLElement>('[aria-label="Library sections"] [aria-checked="true"]')
            ?.focus();
        }
      }}
      options={sections.map(({ value, label, count }) => ({
        value,
        label,
        trailing:
          count > 0 ? (
            <CountBadge size="sm" tone={tab === value ? 'active' : 'recessed'}>
              {count}
            </CountBadge>
          ) : undefined,
      }))}
    />
  );

  const page = (
    <Page measure="wide" scrollRef={scrollRef} inert={!!openArtifact} className="isolate">
      <PageHeader
        title="Library"
        description={
          tab === 'memory'
            ? 'What your agents know about you and your projects.'
            : tab === 'changes'
              ? 'Branches and pull requests saved by your agents.'
              : 'Work you and your agents have saved across projects.'
        }
        className="pb-4"
        actions={
          <div className="flex h-control-md shrink-0 items-center gap-2">
            {tab === 'artifacts' ? (
              <>
                <Tooltip
                  label="Sync saved Canvas frames and files from the past 30 days"
                  placement="bottom"
                >
                  <Button
                    variant="ghost"
                    icon={RefreshCw}
                    loading={syncingWorkspace}
                    onClick={() => {
                      void handleSyncWorkspace();
                    }}
                  >
                    Sync
                  </Button>
                </Tooltip>
                <Tooltip
                  label="Create a doc, sheet, design, or upload a file"
                  placement="bottom"
                  disabled={newMenuOpen}
                >
                  <Button
                    ref={newBtnRef}
                    variant="primary"
                    loading={creatingArtifact}
                    onClick={() => {
                      setNewMenuOpen((prev) => !prev);
                    }}
                  >
                    <span className="inline-flex items-center gap-1.5">
                      <span>New</span>
                      <ChevronDown className="size-3.5 opacity-80" aria-hidden="true" />
                    </span>
                  </Button>
                </Tooltip>
                <Menu
                  open={newMenuOpen}
                  anchorRef={newBtnRef}
                  label="Create new artifact"
                  placement="bottom-end"
                  width={210}
                  onClose={() => {
                    setNewMenuOpen(false);
                  }}
                >
                  <Menu.Item
                    icon={FileText}
                    onSelect={() => {
                      void handleQuickCreate('doc');
                    }}
                  >
                    Doc
                  </Menu.Item>
                  <Menu.Item
                    icon={Table}
                    onSelect={() => {
                      void handleQuickCreate('table');
                    }}
                  >
                    Sheet
                  </Menu.Item>
                  <Menu.Item
                    icon={DesignCanvas}
                    onSelect={() => {
                      startCanvasChat(null);
                    }}
                  >
                    Design
                  </Menu.Item>
                  <Menu.Divider />
                  <Menu.Item
                    icon={Upload}
                    onSelect={() => {
                      uploadInputRef.current?.click();
                    }}
                  >
                    Upload file…
                  </Menu.Item>
                </Menu>
                <input
                  ref={uploadInputRef}
                  type="file"
                  accept=".md,.markdown,.txt,.csv,.tsv,.json,.yaml,.yml"
                  className="hidden"
                  onChange={(event) => {
                    void handleUploadFile(event);
                  }}
                />
              </>
            ) : tab === 'memory' && !memoryPanel ? (
              <>
                <Tooltip label="Import rules from Claude Code, Codex, and Droid" placement="bottom">
                  <Button
                    variant="secondary"
                    icon={Download}
                    onClick={() => {
                      setImportOpen(true);
                    }}
                  >
                    Import
                  </Button>
                </Tooltip>
                <Tooltip label="Add a preference, rule, or fact" placement="bottom">
                  <Button
                    variant="primary"
                    icon={Plus}
                    onClick={() => {
                      setMemoryEditorEntry('new');
                    }}
                  >
                    Add memory
                  </Button>
                </Tooltip>
              </>
            ) : null}
          </div>
        }
      />

      {(tab === 'memory' || !snapshot) && (
        <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
          {sectionSwitch}
          {tab === 'memory' && (
            <div className="flex items-center gap-1">
              <Tooltip label="See when agents accessed personal memories">
                <Button
                  variant="ghost"
                  size="sm"
                  aria-pressed={memoryPanel === 'personal'}
                  onClick={() => {
                    setMemoryPanel(memoryPanel === 'personal' ? null : 'personal');
                  }}
                >
                  Personal log
                </Button>
              </Tooltip>
              <Tooltip label="Preview the shared header and manage harness settings">
                <Button
                  variant="ghost"
                  size="sm"
                  aria-pressed={memoryPanel === 'settings'}
                  onClick={() => {
                    setMemoryPanel(memoryPanel === 'settings' ? null : 'settings');
                  }}
                >
                  Header &amp; harnesses
                </Button>
              </Tooltip>
            </div>
          )}
        </div>
      )}
      {error && (
        <div className="mb-4 flex items-center justify-between gap-3 rounded-xl bg-danger-soft px-4 py-3 text-body text-danger">
          <span>{error}</span>
          <Button
            variant="ghost"
            size="sm"
            icon={RefreshCw}
            onClick={() => {
              void refresh();
            }}
          >
            Retry
          </Button>
        </div>
      )}

      {loading && !snapshot ? (
        <div role="status" aria-label="Loading Library" className="space-y-4">
          {[0, 1, 2, 3].map((idx) => (
            <div key={idx} className="h-10 animate-pulse rounded-md bg-surface" />
          ))}
        </div>
      ) : snapshot ? (
        tab !== 'memory' ? (
          <ArtifactsSection
            key={tab}
            scrollRef={scrollRef}
            changesOnly={tab === 'changes'}
            sections={sectionSwitch}
            artifacts={tab === 'changes' ? changes : files}
            totalCount={tab === 'changes' ? totalChangesCount : totalFilesCount}
            totalActiveCount={tab === 'changes' ? activeChangesCount : activeFilesCount}
            totalArchivedCount={tab === 'changes' ? archivedChangesCount : archivedFilesCount}
            projects={projects}
            objectUrl={objectUrl}
            onOpenArtifact={(artifact) => {
              selectOpenArtifact(artifact.id, artifact);
            }}
            onTogglePin={(artifact) => {
              void handleUpdateArtifact({ id: artifact.id, pinned: !artifact.pinned });
            }}
            onDeleteArtifact={(artifact) => {
              void handleDeleteArtifact(artifact.id);
            }}
            onAddToChat={(artifact) => {
              onAddArtifactToChat(artifact);
            }}
          />
        ) : memoryPanel ? (
          <div className="space-y-4">
            <Tooltip label="Back to memory">
              <Button
                variant="ghost"
                size="sm"
                icon={ArrowLeft}
                onClick={() => {
                  setMemoryPanel(null);
                }}
              >
                Memory
              </Button>
            </Tooltip>
            {memoryPanel === 'personal' ? (
              <PersonalReadLog reads={snapshot.personalReads} />
            ) : (
              <HeaderAndHarnessesPanel
                profile={snapshot.profile}
                initialPreview={snapshot.headerPreview}
                projects={projects}
                memories={snapshot.memories}
                memoryTidy={snapshot.memoryTidy}
                onSnapshot={setSnapshot}
                onToggleHarnessOnly={handleToggleHarnessOnly}
              />
            )}
          </div>
        ) : (
          <UnifiedMemoryView
            memories={snapshot.memories}
            totalActiveCount={snapshot.counts?.activeMemories}
            totalRetiredCount={snapshot.counts?.retiredMemories}
            profile={snapshot.profile}
            busyId={busyId}
            onSnapshot={setSnapshot}
            onUpdateProfile={handleUpdateProfile}
            onQuickCreateMemory={handleQuickCreateMemory}
            onAddMemory={() => {
              setMemoryEditorEntry('new');
            }}
            onEditMemory={(entry) => {
              setMemoryEditorEntry(entry);
            }}
            onToggleRetire={handleToggleRetire}
            onUndoAgentChange={handleUndoAgentChange}
            onDeleteMemory={handleDeleteMemory}
            onDeleteGroup={handleDeleteGroup}
          />
        )
      ) : null}

      {memoryEditorEntry !== null && (
        <MemoryEditorDialog
          entry={memoryEditorEntry === 'new' ? null : memoryEditorEntry}
          projects={projects}
          workspaceScopes={workspaceScopes}
          saving={savingDialog}
          onSave={handleSaveMemory}
          onClose={() => {
            setMemoryEditorEntry(null);
          }}
        />
      )}

      {importOpen && (
        <MemoryImportDialog
          defaultProvider={defaultProvider}
          defaultModelId={defaultModelId}
          defaultCwd={defaultCwd}
          onImported={(result) => {
            void refresh();
            if (result.sessionId) {
              onOpenSession?.(result.sessionId);
            } else if (result.importedCount > 0) {
              setTab('memory');
            }
          }}
          onClose={() => {
            setImportOpen(false);
          }}
        />
      )}
    </Page>
  );

  return (
    <div className="relative h-full min-h-0 min-w-0 flex-1">
      {page}
      {openArtifact && (
        <div className="no-drag absolute inset-0">
          <ArtifactWorkspaceView
            key={openArtifact.id}
            artifact={openArtifact}
            objectUrl={objectUrl}
            onBack={() => {
              setTab(openArtifact.kind === 'change' ? 'changes' : 'artifacts');
              selectOpenArtifact(null);
            }}
            onUpdate={handleUpdateArtifact}
            onDelete={handleDeleteArtifact}
            onAddToChat={onAddArtifactToChat}
          />
        </div>
      )}
    </div>
  );
}
