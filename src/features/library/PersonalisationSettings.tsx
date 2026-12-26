import { useMemo, useState } from 'react';
import { ChevronDown, ChevronRight, Download, Plus, RefreshCw, ShieldCheck } from '@droidex/icons';
import { LISTED_HARNESSES, type MemoryEntry } from '@droidex/protocol';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { PageHeader } from '../../components/ui/Page';
import { Tooltip } from '../../components/ui/Tooltip';
import { shallowEqual, useStoreDispatch, useStoreSelector } from '../../hooks/useStore';
import { PROVIDER_LABELS } from '../providers/providerIdentity';
import { useProjects } from '../projects/client';
import { MemoryEditorDialog } from './MemoryEditorDialog';
import { HeaderAndHarnessesPanel, PersonalReadLog } from './MemoryHeaderHarnesses';
import { MemoryImportDialog } from './MemoryImportDialog';
import { UnifiedMemoryView } from './UnifiedMemoryView';
import { useLibrary } from './useLibrary';
import { useMemoryActions } from './useMemoryActions';

const EVERY_HARNESS = new Intl.ListFormat('en', { type: 'conjunction' }).format(
  LISTED_HARNESSES.map((provider) => PROVIDER_LABELS[provider]),
);

export function PersonalisationSettings() {
  const dispatch = useStoreDispatch();
  const { projects } = useProjects();
  const { workspaceCwds, activeSession, models } = useStoreSelector(
    (state) => ({
      workspaceCwds: state.workspaceCwds,
      activeSession: state.activeAppSessionId ? state.sessions[state.activeAppSessionId] : null,
      models: state.models,
    }),
    shallowEqual,
  );
  const { snapshot, loading, error, refresh, setSnapshot } = useLibrary();

  const [detailOpen, setDetailOpen] = useState(false);
  const [editorEntry, setEditorEntry] = useState<MemoryEntry | 'new' | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [showPersonalLog, setShowPersonalLog] = useState(false);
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
  } = useMemoryActions(snapshot, setSnapshot, { toastOnProfileSave: true });

  const workspaceScopes = useMemo(
    () => workspaceCwds.map((cwd) => ({ cwd, executionCwds: [cwd] })),
    [workspaceCwds],
  );

  const defaultModelId =
    activeSession?.modelId ?? models.find((model) => model.isDefault)?.id ?? models.at(0)?.id;

  const handleSaveMemory = (draft: Parameters<typeof saveMemory>[0]) =>
    saveMemory(draft, () => {
      setEditorEntry(null);
    });

  return (
    // Room below for the quick memory button that floats over the page.
    <div className="pb-16">
      {!detailOpen && (
        <PageHeader
          title="Personalisation"
          description={`Shared memory and working preferences across ${EVERY_HARNESS}.`}
          actions={
            <div className="flex items-center gap-2">
              <Tooltip label="Import memories from local harness files" placement="bottom">
                <Button
                  variant="secondary"
                  size="sm"
                  icon={Download}
                  onClick={() => {
                    setImportOpen(true);
                  }}
                >
                  Import
                </Button>
              </Tooltip>
              <Tooltip label="Add a new memory rule or fact" placement="bottom">
                <Button
                  variant="primary"
                  size="sm"
                  icon={Plus}
                  onClick={() => {
                    setEditorEntry('new');
                  }}
                >
                  Add memory
                </Button>
              </Tooltip>
            </div>
          }
        />
      )}

      {error && (
        <div className="mb-6 flex items-center justify-between gap-3 rounded-xl bg-danger-soft px-4 py-3 text-body text-danger">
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
        <div className="space-y-3">
          <div className="h-12 animate-pulse rounded-xl bg-surface" />
          <div className="h-12 animate-pulse rounded-xl bg-surface" />
          <div className="h-12 animate-pulse rounded-xl bg-surface" />
        </div>
      ) : snapshot ? (
        <div className="space-y-8">
          <UnifiedMemoryView
            memories={snapshot.memories}
            suggestions={snapshot.memorySuggestions ?? []}
            totalActiveCount={snapshot.counts?.activeMemories}
            totalRetiredCount={snapshot.counts?.retiredMemories}
            profile={snapshot.profile}
            busyId={busyId}
            backLabel="Personalisation"
            onDetailChange={setDetailOpen}
            onSnapshot={setSnapshot}
            onUpdateProfile={handleUpdateProfile}
            onQuickCreateMemory={handleQuickCreateMemory}
            onAddMemory={() => {
              setEditorEntry('new');
            }}
            onEditMemory={(entry) => {
              setEditorEntry(entry);
            }}
            onToggleRetire={handleToggleRetire}
            onUndoAgentChange={handleUndoAgentChange}
            onAnswerSuggestion={handleAnswerSuggestion}
            onDeleteMemory={handleDeleteMemory}
            onDeleteGroup={handleDeleteGroup}
            onOpenImport={() => {
              setImportOpen(true);
            }}
          />

          {!detailOpen && (
            <div className="space-y-6">
              <HeaderAndHarnessesPanel
                profile={snapshot.profile}
                initialPreview={snapshot.headerPreview}
                projects={projects}
                memories={snapshot.memories}
                memoryTidy={snapshot.memoryTidy}
                memoryLearning={snapshot.memoryLearning}
                onSnapshot={setSnapshot}
                onToggleHarnessOnly={handleToggleHarnessOnly}
                showHeaderPreview={showAdvanced}
              />

              <div className="flex flex-wrap items-center gap-2">
                <Tooltip
                  label="Inspect the exact 2,000-character system prompt header"
                  placement="top"
                >
                  <Button
                    variant="ghost"
                    size="sm"
                    icon={showAdvanced ? ChevronDown : ChevronRight}
                    onClick={() => {
                      setShowAdvanced((prev) => !prev);
                    }}
                  >
                    {showAdvanced ? 'Hide session header preview' : 'Preview session header'}
                  </Button>
                </Tooltip>
                <Tooltip label="See when an agent explicitly read a personal fact" placement="top">
                  <Button
                    variant="ghost"
                    size="sm"
                    icon={ShieldCheck}
                    onClick={() => {
                      setShowPersonalLog((prev) => !prev);
                    }}
                  >
                    {showPersonalLog
                      ? 'Hide personal log'
                      : `Personal read log (${String(snapshot.personalReads.length)})`}
                  </Button>
                </Tooltip>
              </div>

              {showPersonalLog && (
                <Card padded className="space-y-3">
                  <div className="text-body-strong text-primary">Personal read log</div>
                  <PersonalReadLog reads={snapshot.personalReads} />
                </Card>
              )}
            </div>
          )}
        </div>
      ) : null}

      {editorEntry !== null && (
        <MemoryEditorDialog
          entry={editorEntry === 'new' ? null : editorEntry}
          projects={projects}
          workspaceScopes={workspaceScopes}
          saving={savingDialog}
          onSave={handleSaveMemory}
          onClose={() => {
            setEditorEntry(null);
          }}
        />
      )}

      {importOpen && (
        <MemoryImportDialog
          defaultProvider={activeSession?.provider}
          defaultModelId={defaultModelId}
          defaultCwd={activeSession?.cwd ?? workspaceCwds[0]}
          onImported={(result) => {
            void refresh();
            if (result.sessionId) {
              dispatch({ type: 'TOGGLE_SETTINGS' });
              dispatch({ type: 'SET_ACTIVE_SESSION', id: result.sessionId });
              dispatch({ type: 'SELECT_CHILD', selection: null });
            }
          }}
          onClose={() => {
            setImportOpen(false);
          }}
        />
      )}
    </div>
  );
}
