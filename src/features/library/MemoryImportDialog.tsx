import { useEffect, useMemo, useState } from 'react';
import { Check, Download, RefreshCw, Search, Skill, X } from '@droidex/icons';
import type { MemoryImportCategory, MemoryImportSource, ProviderKind } from '@droidex/protocol';
import { ModelIcon } from '../../components/ModelIcon';
import { PROVIDER_MARKS } from '../providers/providerIdentity';
import { Badge } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { Dialog, DialogActions, DialogBody, DialogTitle } from '../../components/ui/Dialog';
import { EmptyState } from '../../components/ui/EmptyState';
import { Input } from '../../components/ui/Field';
import { SegmentedControl } from '../../components/ui/SegmentedControl';
import { Tooltip } from '../../components/ui/Tooltip';
import { toast } from '../../lib/toast';
import {
  installDroidexMemorySkill,
  runLibraryImport,
  scanLibraryImportSources,
} from './libraryClient';
import { formatFileSize, IMPORT_CATEGORY_LABELS } from './libraryFormat';

interface MemoryImportDialogProps {
  defaultProvider?: ProviderKind;
  defaultModelId?: string;
  defaultCwd?: string;
  onImported: (result: { importedCount: number; sessionId?: string }) => void;
  onClose: () => void;
}

const DEFAULT_SELECTED_CATEGORIES = new Set<MemoryImportCategory>([
  'harness-instructions',
  'droidex-memory',
  'droidex-notes',
]);

const GROUP_ORDER: MemoryImportCategory[] = [
  'harness-instructions',
  'droidex-memory',
  'droidex-notes',
  'claude-memory',
  'codex-memory',
];

export function MemoryImportDialog({
  defaultProvider,
  defaultModelId,
  defaultCwd,
  onImported,
  onClose,
}: MemoryImportDialogProps) {
  const [sources, setSources] = useState<MemoryImportSource[]>([]);
  const [maxAgentBytes, setMaxAgentBytes] = useState(128 * 1024);
  const [selectedPaths, setSelectedPaths] = useState<Set<string>>(new Set());
  const [filterQuery, setFilterQuery] = useState('');
  const [mode, setMode] = useState<'local' | 'agent'>('local');
  const [scanning, setScanning] = useState(true);
  const [running, setRunning] = useState(false);
  const [installingSkill, setInstallingSkill] = useState(false);
  const [skillPath, setSkillPath] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const scan = async () => {
    setScanning(true);
    setError(null);
    try {
      const response = await scanLibraryImportSources();
      setSources(response.sources);
      setMaxAgentBytes(response.maxAgentBytes);
      setSelectedPaths(
        new Set(
          response.sources
            .filter(
              (item) => !item.alreadyImported && DEFAULT_SELECTED_CATEGORIES.has(item.category),
            )
            .map((item) => item.path),
        ),
      );
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not scan harness memory files.');
    } finally {
      setScanning(false);
    }
  };

  useEffect(() => {
    void scan();
  }, []);

  const filteredSources = useMemo(() => {
    const q = filterQuery.trim().toLowerCase();
    if (!q) return sources;
    return sources.filter(
      (item) =>
        item.label.toLowerCase().includes(q) ||
        item.path.toLowerCase().includes(q) ||
        (item.workspaceLabel?.toLowerCase().includes(q) ?? false),
    );
  }, [sources, filterQuery]);

  const groupedSources = useMemo(() => {
    const map = new Map<MemoryImportCategory, MemoryImportSource[]>();
    for (const item of filteredSources) {
      const list = map.get(item.category) ?? [];
      list.push(item);
      map.set(item.category, list);
    }
    return GROUP_ORDER.filter((cat) => (map.get(cat)?.length ?? 0) > 0).map((cat) => ({
      category: cat,
      label: IMPORT_CATEGORY_LABELS[cat],
      items: map.get(cat) ?? [],
    }));
  }, [filteredSources]);

  const { selectedBytes, selectedEstimatedItems } = useMemo(() => {
    let bytes = 0;
    let items = 0;
    for (const source of sources) {
      if (!selectedPaths.has(source.path)) continue;
      bytes += source.sizeBytes;
      items += source.estimatedItems;
    }
    return { selectedBytes: bytes, selectedEstimatedItems: items };
  }, [sources, selectedPaths]);

  const overAgentCap = mode === 'agent' && selectedBytes > maxAgentBytes;

  const togglePath = (path: string) => {
    setSelectedPaths((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  };

  const toggleGroup = (items: readonly MemoryImportSource[]) => {
    setSelectedPaths((prev) => {
      const next = new Set(prev);
      const allChecked = items.every((item) => next.has(item.path));
      for (const item of items) {
        if (allChecked) next.delete(item.path);
        else next.add(item.path);
      }
      return next;
    });
  };

  const selectRecommended = () => {
    setSelectedPaths(
      new Set(
        sources
          .filter((item) => !item.alreadyImported && DEFAULT_SELECTED_CATEGORIES.has(item.category))
          .map((item) => item.path),
      ),
    );
  };

  const selectNone = () => {
    setSelectedPaths(new Set());
  };

  const startImport = async () => {
    const paths = Array.from(selectedPaths);
    if (paths.length === 0 || overAgentCap) return;
    setRunning(true);
    setError(null);
    try {
      const result = await runLibraryImport({
        sourcePaths: paths,
        mode,
        provider: defaultProvider,
        modelId: defaultModelId,
        cwd: defaultCwd,
      });
      if (result.sessionId) {
        toast.success('Read-only import session started. Distilled rules will be added to memory.');
      } else {
        toast.success(
          `Imported ${String(result.importedCount)} ${result.importedCount === 1 ? 'memory' : 'memories'}` +
            (result.skippedDuplicateCount > 0
              ? ` (${String(result.skippedDuplicateCount)} duplicates skipped)`
              : ''),
        );
      }
      onImported({ importedCount: result.importedCount, sessionId: result.sessionId });
      onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Import failed.');
    } finally {
      setRunning(false);
    }
  };

  const installSkill = async () => {
    setInstallingSkill(true);
    try {
      const result = await installDroidexMemorySkill();
      setSkillPath(result.path);
      toast.success(
        result.created ? 'Installed droidex-memory skill' : 'Updated droidex-memory skill',
      );
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : 'Could not install skill.');
    } finally {
      setInstallingSkill(false);
    }
  };

  return (
    <Dialog size="content" onClose={onClose} dismissible={!running}>
      <DialogTitle>Import memory from harnesses</DialogTitle>
      <DialogBody className="space-y-4">
        <p className="text-pretty text-body text-muted">
          Select the instruction or memory files you want to import. High-signal rules are added
          directly to your active memory, skipping duplicates and replacing superseded rules.
        </p>

        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-elevated/55 px-4 py-3">
          <div>
            <div className="text-body-strong text-primary">Import method</div>
            <div className="mt-0.5 text-caption text-muted">
              {mode === 'local'
                ? 'Fast local parser extracts concise rules and skips code blocks, logs, and duplicates.'
                : `Read-only agent distills messy notes into clean rules (up to ${formatFileSize(maxAgentBytes)}).`}
            </div>
          </div>
          <SegmentedControl<'local' | 'agent'>
            label="Import method"
            size="sm"
            value={mode}
            onChange={setMode}
            options={[
              { value: 'local', label: 'Instant local' },
              { value: 'agent', label: 'Sort with agent' },
            ]}
          />
        </div>

        <div className="space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-label text-secondary">Discovered files ({sources.length})</span>
            <div className="flex items-center gap-1.5">
              {sources.length > 0 && (
                <>
                  <Tooltip label="Select high-signal instruction and notes files" placement="top">
                    <Button variant="ghost" size="sm" onClick={selectRecommended}>
                      Recommended
                    </Button>
                  </Tooltip>
                  <Tooltip label="Uncheck all files" placement="top">
                    <Button variant="ghost" size="sm" onClick={selectNone}>
                      Clear
                    </Button>
                  </Tooltip>
                </>
              )}
              <Tooltip label="Scan disk again for local memory files" placement="top">
                <Button
                  variant="ghost"
                  size="sm"
                  icon={RefreshCw}
                  loading={scanning}
                  onClick={() => {
                    void scan();
                  }}
                >
                  Rescan
                </Button>
              </Tooltip>
            </div>
          </div>

          {sources.length > 8 && (
            <Input
              variant="compact"
              aria-label="Filter discovered files"
              value={filterQuery}
              onChange={(event) => {
                setFilterQuery(event.target.value);
              }}
              placeholder="Filter files by harness, workspace, or name…"
              leading={<Search className="mr-2 size-icon-sm" aria-hidden="true" />}
              actions={
                filterQuery ? (
                  <Tooltip label="Clear filter" placement="top">
                    <Button
                      variant="ghost"
                      size="sm"
                      icon={X}
                      aria-label="Clear file filter"
                      onClick={() => {
                        setFilterQuery('');
                      }}
                    />
                  </Tooltip>
                ) : undefined
              }
            />
          )}

          {scanning ? (
            <div className="rounded-xl bg-elevated/40 p-6 text-center text-body text-muted">
              Scanning local harness instruction and memory files…
            </div>
          ) : sources.length === 0 ? (
            <EmptyState
              icon={Download}
              title="No local memory files found"
              description="Checked Claude Code, Codex, Droid, OpenCode, and DROIDEX notes directories."
            />
          ) : groupedSources.length === 0 ? (
            <div className="rounded-xl bg-elevated/40 p-5 text-center text-body text-muted">
              No files match “{filterQuery}”.
            </div>
          ) : (
            <div className="max-h-72 space-y-3 overflow-y-auto pr-1">
              {groupedSources.map((group) => {
                const groupSelectedCount = group.items.filter((item) =>
                  selectedPaths.has(item.path),
                ).length;
                const allGroupSelected = groupSelectedCount === group.items.length;
                return (
                  <div key={group.category} className="space-y-1.5">
                    <div className="flex items-center justify-between px-1">
                      <span className="text-caption font-medium text-muted">
                        {group.label} ({group.items.length})
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          toggleGroup(group.items);
                        }}
                        className="text-caption font-medium text-secondary transition-colors hover:text-primary"
                      >
                        {allGroupSelected ? 'Unselect group' : 'Select group'}
                      </button>
                    </div>
                    {group.items.map((source) => {
                      const checked = selectedPaths.has(source.path);
                      return (
                        <button
                          key={source.id}
                          type="button"
                          role="checkbox"
                          aria-checked={checked}
                          onClick={() => {
                            togglePath(source.path);
                          }}
                          className={`flex w-full items-center justify-between gap-3 rounded-lg px-3.5 py-2.5 text-left transition-colors ${
                            checked ? 'bg-active' : 'bg-elevated/50 hover:bg-elevated'
                          }`}
                        >
                          <div className="flex min-w-0 items-center gap-2.5">
                            <span
                              className={`flex size-4 shrink-0 items-center justify-center rounded-sm ${
                                checked ? 'bg-accent text-bg' : 'bg-surface'
                              }`}
                            >
                              {checked && <Check className="size-3" aria-hidden="true" />}
                            </span>
                            {source.harness && (
                              <ModelIcon provider={PROVIDER_MARKS[source.harness]} size={14} />
                            )}
                            <div className="min-w-0">
                              <div className="truncate text-body text-primary">{source.label}</div>
                              <div className="truncate text-caption text-muted">{source.path}</div>
                            </div>
                          </div>
                          <div className="flex shrink-0 items-center gap-2">
                            {source.alreadyImported && <Badge tone="neutral">Imported</Badge>}
                            <span className="text-caption tabular-nums text-secondary">
                              {source.estimatedItems}{' '}
                              {source.estimatedItems === 1 ? 'item' : 'items'}
                            </span>
                            <span className="w-14 text-right text-caption tabular-nums text-muted">
                              {formatFileSize(source.sizeBytes)}
                            </span>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {overAgentCap && (
          <p role="alert" className="text-caption text-danger">
            Selected files ({formatFileSize(selectedBytes)}) exceed the{' '}
            {formatFileSize(maxAgentBytes)} agent-sort limit. Deselect a few files or use Instant
            local import.
          </p>
        )}

        {error && (
          <p role="alert" className="text-caption text-danger">
            {error}
          </p>
        )}

        <div className="flex items-center justify-between gap-3 rounded-xl bg-elevated/45 px-4 py-3">
          <div className="flex items-start gap-2.5">
            <Skill className="mt-0.5 size-icon-sm shrink-0 text-muted" aria-hidden="true" />
            <div>
              <div className="text-body text-primary">Install shared memory skill</div>
              <div className="mt-0.5 text-caption text-muted">
                {skillPath
                  ? `Installed at ${skillPath}`
                  : 'Adds ~/.agents/skills/droidex-memory/SKILL.md so terminal harnesses know how to use Library.'}
              </div>
            </div>
          </div>
          <Tooltip label="Write ~/.agents/skills/droidex-memory/SKILL.md" placement="top">
            <Button
              variant="secondary"
              size="sm"
              loading={installingSkill}
              onClick={() => {
                void installSkill();
              }}
            >
              {skillPath ? 'Reinstall' : 'Install skill'}
            </Button>
          </Tooltip>
        </div>
      </DialogBody>
      <DialogActions>
        <div className="mr-auto text-caption tabular-nums text-muted">
          {selectedPaths.size} {selectedPaths.size === 1 ? 'file' : 'files'} · ~
          {selectedEstimatedItems} {selectedEstimatedItems === 1 ? 'item' : 'items'} ·{' '}
          {formatFileSize(selectedBytes)}
        </div>
        <Button variant="ghost" onClick={onClose} disabled={running}>
          Cancel
        </Button>
        <Button
          variant="primary"
          loading={running}
          disabled={running || selectedPaths.size === 0 || overAgentCap}
          onClick={() => {
            void startImport();
          }}
        >
          {mode === 'local'
            ? selectedEstimatedItems > 0
              ? `Import ${String(selectedEstimatedItems)} to memory`
              : 'Import to memory'
            : 'Start agent import'}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
