import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { Download, Plus, RefreshCw } from '@droidex/icons';
import type { ArtifactRecord, MemoryEntry, ProjectView, ProviderKind } from '@droidex/protocol';
import type { WorkspaceScope } from '../../lib/workspaces';
import { CountBadge } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { Page, PageHeader } from '../../components/ui/Page';
import { SegmentedControl } from '../../components/ui/SegmentedControl';
import { Tooltip } from '../../components/ui/Tooltip';
import { toast } from '../../lib/toast';
import { deleteLibraryArtifact, readLibraryArtifact, updateLibraryArtifact } from './libraryClient';
import { useStoreApi } from '../../hooks/useStore';
import { removeUnusedArtifact } from './removeUnusedArtifact';
import { useLibrary } from './useLibrary';
import { useMemoryActions } from './useMemoryActions';
import { ArtifactsSection } from './ArtifactsSection';
import { ArtifactsHeader } from './ArtifactsHeader';
import { projectFolders } from './projectFolders';
import { ArtifactWorkspaceView } from './ArtifactWorkspaceView';
import { HeaderAndHarnessesPanel, PersonalReadLog } from './MemoryHeaderHarnesses';
import { UnifiedMemoryView } from './UnifiedMemoryView';
import { MemoryEditorDialog } from './MemoryEditorDialog';
import { MemoryImportDialog } from './MemoryImportDialog';
import { BackButton } from '../../components/ui/BackButton';

type LibraryTab = 'memory' | 'artifacts' | 'changes';

interface LibraryViewProps {
  projects: readonly ProjectView[];
  workspaceScopes: readonly WorkspaceScope[];
  defaultProvider?: ProviderKind;
  defaultModelId?: string;
  defaultCwd?: string;
  onAddArtifactToChat: (artifact: ArtifactRecord, content?: string) => void;
  onOpenSession?: (sessionId: string) => void;
  onOpenProject?: (projectId: string) => void;
}

export function LibraryView({
  projects,
  workspaceScopes,
  defaultProvider,
  defaultModelId,
  defaultCwd,
  onAddArtifactToChat,
  onOpenSession,
  onOpenProject,
}: LibraryViewProps) {
  const { snapshot, loading, error, refresh, setSnapshot, objectUrl } = useLibrary();
  const scrollRef = useRef<HTMLDivElement>(null);
  const backRef = useRef<HTMLButtonElement>(null);
  const [memoryPanel, setMemoryPanel] = useState<'personal' | 'settings' | null>(null);
  const [tab, setTab] = useState<LibraryTab>('artifacts');
  const [openArtifactId, setOpenArtifactId] = useState<string | null>(null);
  const [openFolderId, setOpenFolderId] = useState<string | null>(null);
  // The folder a project's page was left from, which takes focus back on the Library page.
  const [leftFolderId, setLeftFolderId] = useState<string | null>(null);
  const [memoryEditorEntry, setMemoryEditorEntry] = useState<MemoryEntry | 'new' | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const {
    busyId,
    savingDialog,
    handleUpdateProfile,
    handleQuickCreateMemory,
    handleSaveMemory: saveMemory,
    handleToggleRetire,
    handleUndoAgentChange,
    handleAnswerSuggestion,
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

  // However it is left: Back, another artifact, or another page of the app.
  const { getState } = useStoreApi();
  useEffect(() => {
    if (!openArtifactId) return;
    return () => void removeUnusedArtifact(openArtifactId, getState);
  }, [openArtifactId, getState]);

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
    // An archived artifact is not in the snapshot, so each change reads it again.
  }, [openArtifactId, selectOpenArtifact, snapshot, snapshotArtifact]);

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

  const folders = useMemo(
    () => projectFolders(snapshot?.artifactProjects ?? [], projects),
    [snapshot?.artifactProjects, projects],
  );
  const folder =
    tab === 'artifacts' ? (folders.find((item) => item.id === openFolderId) ?? null) : null;
  const showFolder = (id: string | null) => {
    flushSync(() => {
      setLeftFolderId(id === null ? openFolderId : null);
      setOpenFolderId(id);
    });
    if (id !== null) {
      scrollRef.current?.scrollTo(0, 0);
      backRef.current?.focus({ preventScroll: true });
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
          setLeftFolderId(null);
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

  const project = folder ? projects.find((item) => item.id === folder.id) : undefined;

  const page = (
    <Page
      measure="wide"
      scrollRef={scrollRef}
      inert={!!openArtifact}
      className="isolate"
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || event.defaultPrevented || !folder) return;
        event.preventDefault();
        showFolder(null);
      }}
    >
      {tab === 'artifacts' ? (
        <ArtifactsHeader
          folder={folder}
          backRef={backRef}
          onBack={() => {
            showFolder(null);
          }}
          onOpenProject={
            project && onOpenProject
              ? () => {
                  onOpenProject(project.id);
                }
              : undefined
          }
          onRefresh={refresh}
          onCreated={(created) => {
            selectOpenArtifact(created.id, created);
          }}
        />
      ) : (
        <PageHeader
          title="Library"
          description={
            tab === 'memory'
              ? 'What your agents know about you and your projects.'
              : 'Branches and pull requests saved by your agents.'
          }
          className="pb-4"
          actions={
            tab === 'memory' && !memoryPanel ? (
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
            ) : undefined
          }
        />
      )}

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
            key={`${tab}:${folder?.id ?? ''}`}
            scrollRef={scrollRef}
            changesOnly={tab === 'changes'}
            sections={sectionSwitch}
            artifacts={tab === 'changes' ? changes : files}
            artifactTags={tab === 'changes' ? undefined : snapshot.artifactTags}
            totalCount={tab === 'changes' ? totalChangesCount : totalFilesCount}
            totalActiveCount={tab === 'changes' ? activeChangesCount : activeFilesCount}
            totalArchivedCount={tab === 'changes' ? archivedChangesCount : archivedFilesCount}
            projects={projects}
            folders={folders}
            folder={folder}
            leftFolderId={leftFolderId}
            onOpenFolder={(next) => {
              showFolder(next.id);
            }}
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
            <BackButton
              to="Memory"
              named
              onClick={() => {
                setMemoryPanel(null);
              }}
            />
            {memoryPanel === 'personal' ? (
              <PersonalReadLog reads={snapshot.personalReads} />
            ) : (
              <HeaderAndHarnessesPanel
                profile={snapshot.profile}
                initialPreview={snapshot.headerPreview}
                projects={projects}
                memories={snapshot.memories}
                memoryTidy={snapshot.memoryTidy}
                memoryLearning={snapshot.memoryLearning}
                onSnapshot={setSnapshot}
                onToggleHarnessOnly={handleToggleHarnessOnly}
              />
            )}
          </div>
        ) : (
          // Room for the quick memory button that floats over the page.
          <div className="pb-16">
            <UnifiedMemoryView
              memories={snapshot.memories}
              suggestions={snapshot.memorySuggestions ?? []}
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
              onAnswerSuggestion={handleAnswerSuggestion}
              onDeleteMemory={handleDeleteMemory}
              onDeleteGroup={handleDeleteGroup}
            />
          </div>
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
