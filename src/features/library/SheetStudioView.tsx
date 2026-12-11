// Full-bleed interactive spreadsheet studio for Library `table` artifacts:
// formula bar, A1-style grid with live formulas, direct keyboard editing,
// floating formatting dock, CSV import/export, and auto-save.

import { useCallback, useEffect, useRef, useState, type ChangeEvent } from 'react';
import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  Archive,
  ArchiveRestore,
  ArrowLeft,
  Bold,
  ChatPlus,
  Check,
  Download,
  Ellipsis,
  Italic,
  Pin,
  PinOff,
  Plus,
  Trash,
  Upload,
} from '@droidex/icons';
import type { ArtifactContentResponse, ArtifactRecord } from '@droidex/protocol';
import { Button } from '../../components/ui/Button';
import { Menu } from '../../components/ui/Menu';
import { Tooltip } from '../../components/ui/Tooltip';
import { useStoreSelector } from '../../hooks/useStore';
import { WINDOW_CONTROLS_LEAD_PX } from '../../lib/windowChrome';
import { cn } from '../../components/ui/cn';
import { SpreadsheetGrid } from '../../components/documents/SpreadsheetGrid';
import { parseCsvToGrid, serializeGridToCsv, type CellAlign, type CellFormat } from './sheetEngine';
import { formatRelativeTime, triggerDownload } from './libraryFormat';

interface SheetStudioViewProps {
  artifact: ArtifactRecord;
  detail: ArtifactContentResponse;

  onBack: () => void;
  onSave: (patch: {
    id: string;
    title?: string;
    content?: string;
    pinned?: boolean;
    archived?: boolean;
  }) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
  onAddToChat: (artifact: ArtifactRecord, content?: string) => void;
  downloadUrl: string | null;
}

export function SheetStudioView({
  artifact,
  detail,
  onBack,
  onSave,
  onDelete,
  onAddToChat,
  downloadUrl,
}: SheetStudioViewProps) {
  const sidebarCollapsed = useStoreSelector((s) => s.sidebarCollapsed);
  const moreBtnRef = useRef<HTMLButtonElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [title, setTitle] = useState(artifact.title);
  const [grid, setGrid] = useState<string[][]>(() => parseCsvToGrid(detail.content ?? ''));
  const [gridDirty, setGridDirty] = useState(false);
  const [selected, setSelected] = useState<{ row: number; col: number }>({ row: 0, col: 0 });
  const [editing, setEditing] = useState(false);
  const [formats, setFormats] = useState<Record<string, CellFormat>>({});
  const [saving, setSaving] = useState(false);
  const [lastSavedAt, setLastSavedAt] = useState<number | null>(null);
  const [moreOpen, setMoreOpen] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [confirmLeave, setConfirmLeave] = useState(false);

  const hydratedVersion = useRef(detail.version);
  const baselineRef = useRef({
    title: artifact.title,
    csv: detail.content ?? '',
  });

  useEffect(() => {
    setTitle(artifact.title);
    baselineRef.current.title = artifact.title;
  }, [artifact.id, artifact.title]);

  useEffect(() => {
    if (detail.artifact.id !== artifact.id || hydratedVersion.current === detail.version) return;
    hydratedVersion.current = detail.version;
    const csv = detail.content ?? '';
    setGrid(parseCsvToGrid(csv));
    setGridDirty(false);
    baselineRef.current = { title: artifact.title, csv };
  }, [artifact.id, artifact.title, detail]);

  const dirty = gridDirty || title.trim() !== baselineRef.current.title.trim();

  const commitSave = useCallback(async () => {
    const cleanTitle = title.trim() || 'Untitled sheet';
    const nextCsv = serializeGridToCsv(grid);
    if (cleanTitle === baselineRef.current.title.trim() && nextCsv === baselineRef.current.csv) {
      setGridDirty(false);
      return;
    }
    setSaving(true);
    try {
      await onSave({ id: artifact.id, title: cleanTitle, content: nextCsv });
      baselineRef.current = { title: cleanTitle, csv: nextCsv };
      setGridDirty(false);
      setLastSavedAt(Date.now());
    } finally {
      setSaving(false);
    }
  }, [artifact.id, grid, onSave, title]);

  const saveActionRef = useRef(() => {
    if (dirty && !saving) void commitSave();
  });
  saveActionRef.current = () => {
    if (dirty && !saving) void commitSave();
  };

  useEffect(() => {
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') {
        event.preventDefault();
        saveActionRef.current();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
    };
  }, []);

  const colCount = grid[0]?.length ?? 10;
  const activeKey = `${String(selected.row)}:${String(selected.col)}`;
  const activeFormat = formats[activeKey] ?? {};

  const setCellValue = (row: number, col: number, value: string) => {
    setGridDirty(true);
    setGrid((prev) =>
      prev.map((r, rIdx) =>
        rIdx === row ? r.map((cell, cIdx) => (cIdx === col ? value : cell)) : r,
      ),
    );
  };

  const toggleFormat = (patch: Partial<CellFormat>) => {
    setFormats((prev) => ({
      ...prev,
      [activeKey]: { ...prev[activeKey], ...patch },
    }));
  };

  const cycleAlign = () => {
    const order: CellAlign[] = ['left', 'center', 'right'];
    const idx = order.indexOf(activeFormat.align ?? 'left');
    toggleFormat({ align: order[(idx + 1) % order.length] });
  };

  const addRow = () => {
    setGridDirty(true);
    setGrid((prev) => [...prev, new Array<string>(colCount).fill('')]);
  };

  const addCol = () => {
    setGridDirty(true);
    setGrid((prev) => prev.map((row) => [...row, '']));
  };

  const handleImportCsvFile = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    const text = await file.text();
    setGridDirty(true);
    setGrid(parseCsvToGrid(text));
    if (title === 'Untitled' || title === 'Untitled sheet') {
      setTitle(file.name.replace(/\.(csv|tsv)$/i, ''));
    }
  };

  const handleBack = () => {
    if (dirty) {
      setConfirmLeave(true);
      return;
    }
    onBack();
  };

  const AlignIcon =
    activeFormat.align === 'center'
      ? AlignCenter
      : activeFormat.align === 'right'
        ? AlignRight
        : AlignLeft;

  return (
    <div className="flex h-full min-h-0 flex-col bg-bg">
      {/* Slim header bar — aligned across all Library studios */}
      <header
        data-electron-drag-region
        style={sidebarCollapsed ? { paddingLeft: WINDOW_CONTROLS_LEAD_PX } : undefined}
        className="flex h-12 shrink-0 items-center justify-between gap-3 bg-bg px-4"
      >
        <div className="flex min-w-0 items-center gap-2">
          <Tooltip label="Back to Library" placement="bottom">
            <Button variant="ghost" size="sm" icon={ArrowLeft} onClick={handleBack}>
              Library
            </Button>
          </Tooltip>
          <span className="text-caption text-muted" aria-hidden="true">
            /
          </span>
          <input
            type="text"
            aria-label="Sheet title"
            value={title}
            placeholder="Untitled sheet"
            onChange={(event) => {
              setTitle(event.target.value);
            }}
            className="w-52 truncate rounded-sm bg-transparent px-1.5 py-0.5 text-body-strong text-primary hover:bg-surface focus:bg-surface focus:outline-none"
          />
          <span className="shrink-0 text-caption tabular-nums text-muted">
            {saving
              ? 'Saving…'
              : dirty
                ? 'Unsaved'
                : lastSavedAt
                  ? 'Saved'
                  : formatRelativeTime(artifact.updatedAt)}
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {dirty && (
            <Tooltip label="Save new version (⌘S)" placement="bottom">
              <Button
                variant="primary"
                size="sm"
                icon={Check}
                loading={saving}
                onClick={() => {
                  void commitSave();
                }}
              >
                Save
              </Button>
            </Tooltip>
          )}
          <Tooltip label="Attach this sheet to your chat" placement="bottom">
            <Button
              variant="secondary"
              size="sm"
              icon={ChatPlus}
              onClick={() => {
                onAddToChat(artifact, serializeGridToCsv(grid));
              }}
            >
              Add to chat
            </Button>
          </Tooltip>
          <Tooltip label="Delete sheet" placement="bottom">
            <Button
              variant="ghost"
              size="sm"
              icon={Trash}
              aria-label="Delete sheet"
              onClick={() => {
                setConfirmDelete(true);
              }}
            />
          </Tooltip>
          <Tooltip label="Sheet actions" placement="bottom" disabled={moreOpen}>
            <Button
              ref={moreBtnRef}
              variant="ghost"
              size="sm"
              icon={Ellipsis}
              aria-label="Sheet actions"
              onClick={() => {
                setMoreOpen((prev) => !prev);
              }}
            />
          </Tooltip>
          <Menu
            open={moreOpen}
            anchorRef={moreBtnRef}
            label="Sheet actions"
            placement="bottom-end"
            width={210}
            onClose={() => {
              setMoreOpen(false);
            }}
          >
            <Menu.Item
              icon={Upload}
              onSelect={() => {
                fileInputRef.current?.click();
              }}
            >
              Import CSV…
            </Menu.Item>
            {downloadUrl && (
              <Menu.Item
                icon={Download}
                onSelect={() => {
                  triggerDownload(
                    downloadUrl,
                    `${(title.trim() || 'sheet').replace(/\s+/g, '-')}.csv`,
                  );
                }}
              >
                Export CSV
              </Menu.Item>
            )}
            <Menu.Item
              icon={artifact.pinned ? PinOff : Pin}
              onSelect={() => {
                void onSave({ id: artifact.id, pinned: !artifact.pinned });
              }}
            >
              {artifact.pinned ? 'Unpin' : 'Pin to top'}
            </Menu.Item>
            <Menu.Divider />
            <Menu.Item
              icon={artifact.archived ? ArchiveRestore : Archive}
              onSelect={() => {
                void onSave({ id: artifact.id, archived: !artifact.archived });
              }}
            >
              {artifact.archived ? 'Restore from archive' : 'Archive'}
            </Menu.Item>
            <Menu.Item
              icon={Trash}
              danger
              onSelect={() => {
                setConfirmDelete(true);
              }}
            >
              Delete sheet
            </Menu.Item>
          </Menu>
        </div>
      </header>

      <input
        ref={fileInputRef}
        type="file"
        accept=".csv,.tsv,text/csv,text/tab-separated-values"
        className="hidden"
        onChange={(event) => {
          void handleImportCsvFile(event);
        }}
      />

      {confirmLeave && (
        <div className="flex items-center justify-between gap-3 bg-elevated px-5 py-2.5 text-label text-primary">
          <span>You have unsaved changes. Save a new version before leaving?</span>
          <div className="flex items-center gap-2">
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                setConfirmLeave(false);
                onBack();
              }}
            >
              Discard changes
            </Button>
            <Button
              variant="primary"
              size="sm"
              loading={saving}
              onClick={() => {
                void commitSave().then(onBack);
              }}
            >
              Save &amp; leave
            </Button>
          </div>
        </div>
      )}

      {confirmDelete && (
        <div className="flex items-center justify-between gap-3 bg-danger-soft px-5 py-2.5 text-label text-danger">
          <span>Delete “{title.trim() || 'Untitled sheet'}” permanently?</span>
          <div className="flex items-center gap-2">
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                setConfirmDelete(false);
              }}
            >
              Cancel
            </Button>
            <Button
              variant="danger"
              size="sm"
              onClick={() => {
                void onDelete(artifact.id).then(onBack);
              }}
            >
              Delete
            </Button>
          </div>
        </div>
      )}

      {/* Shared interactive A1 spreadsheet grid + floating bottom dock */}
      <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
        <SpreadsheetGrid
          grid={grid}
          selected={selected}
          onSelectChange={setSelected}
          editing={editing}
          onEditingChange={setEditing}
          formats={formats}
          onCellChange={setCellValue}
          onAddRow={addRow}
          onAddCol={addCol}
          bottomPadding
        />

        {/* Floating bottom formatting dock */}
        <div className="pointer-events-none absolute inset-x-0 bottom-4 z-20 flex justify-center px-4 pb-1">
          <div className="pointer-events-auto inline-flex items-center gap-1 rounded-full bg-raised/95 px-2.5 py-1.5 shadow-lg frosted-sm">
            <Tooltip label="Bold cell" placement="top">
              <button
                type="button"
                aria-label="Bold cell"
                aria-pressed={Boolean(activeFormat.bold)}
                onClick={() => {
                  toggleFormat({ bold: !activeFormat.bold });
                }}
                className={cn(
                  'flex size-7 cursor-pointer items-center justify-center rounded-full transition-colors',
                  activeFormat.bold
                    ? 'bg-active text-primary'
                    : 'text-secondary hover:bg-active/70 hover:text-primary',
                )}
              >
                <Bold className="size-3.5" aria-hidden="true" />
              </button>
            </Tooltip>
            <Tooltip label="Italic cell" placement="top">
              <button
                type="button"
                aria-label="Italic cell"
                aria-pressed={Boolean(activeFormat.italic)}
                onClick={() => {
                  toggleFormat({ italic: !activeFormat.italic });
                }}
                className={cn(
                  'flex size-7 cursor-pointer items-center justify-center rounded-full transition-colors',
                  activeFormat.italic
                    ? 'bg-active text-primary'
                    : 'text-secondary hover:bg-active/70 hover:text-primary',
                )}
              >
                <Italic className="size-3.5" aria-hidden="true" />
              </button>
            </Tooltip>
            <Tooltip label="Cycle alignment" placement="top">
              <button
                type="button"
                aria-label="Cycle alignment"
                onClick={cycleAlign}
                className="flex size-7 cursor-pointer items-center justify-center rounded-full text-secondary transition-colors hover:bg-active/70 hover:text-primary"
              >
                <AlignIcon className="size-3.5" aria-hidden="true" />
              </button>
            </Tooltip>

            <div className="mx-1 h-4 w-px bg-divider" aria-hidden="true" />

            <Tooltip label="Append a row" placement="top">
              <button
                type="button"
                onClick={addRow}
                className="flex h-7 cursor-pointer items-center gap-1 rounded-full px-2.5 text-caption text-secondary transition-colors hover:bg-active/70 hover:text-primary"
              >
                <Plus className="size-3" aria-hidden="true" />
                <span>Row</span>
              </button>
            </Tooltip>
            <Tooltip label="Append a column" placement="top">
              <button
                type="button"
                onClick={addCol}
                className="flex h-7 cursor-pointer items-center gap-1 rounded-full px-2.5 text-caption text-secondary transition-colors hover:bg-active/70 hover:text-primary"
              >
                <Plus className="size-3" aria-hidden="true" />
                <span>Col</span>
              </button>
            </Tooltip>
            <Tooltip label="Replace grid with a CSV file" placement="top">
              <button
                type="button"
                onClick={() => {
                  fileInputRef.current?.click();
                }}
                className="flex h-7 cursor-pointer items-center gap-1.5 rounded-full px-2.5 text-caption text-secondary transition-colors hover:bg-active/70 hover:text-primary"
              >
                <Upload className="size-3" aria-hidden="true" />
                <span>Import CSV</span>
              </button>
            </Tooltip>

            <div className="mx-1 h-4 w-px bg-divider" aria-hidden="true" />

            <Tooltip label="Attach this sheet to your chat" placement="top">
              <button
                type="button"
                onClick={() => {
                  onAddToChat(artifact, serializeGridToCsv(grid));
                }}
                className="flex h-7 cursor-pointer items-center gap-1.5 rounded-full bg-surface px-3 text-caption font-medium text-primary transition-colors hover:bg-active"
              >
                <ChatPlus className="size-3.5" aria-hidden="true" />
                <span>Add to chat</span>
              </button>
            </Tooltip>
          </div>
        </div>
      </div>

      {/* Bottom sheet tab strip */}
      <div className="h-px shrink-0 bg-divider" aria-hidden="true" />
      <footer className="flex h-9 shrink-0 items-center justify-between bg-surface/60 px-3">
        <div className="flex items-center gap-1.5">
          <Tooltip label="Add row" placement="top">
            <button
              type="button"
              aria-label="Add row"
              onClick={addRow}
              className="flex size-6 cursor-pointer items-center justify-center rounded-md text-muted transition-colors hover:bg-active hover:text-primary"
            >
              <Plus className="size-3.5" aria-hidden="true" />
            </button>
          </Tooltip>
          <span className="rounded-md bg-elevated px-2.5 py-1 text-caption font-medium text-primary">
            Sheet1
          </span>
        </div>
        <span className="text-caption tabular-nums text-muted">
          {grid.length} rows × {colCount} cols
        </span>
      </footer>
    </div>
  );
}
