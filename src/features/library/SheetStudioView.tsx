// Full-bleed interactive spreadsheet studio for Library `table` artifacts:
// formula bar, A1-style grid with live formulas, direct keyboard editing,
// floating formatting dock, CSV import/export, and auto-save.

import { useMemo, useRef, useState, type ChangeEvent } from 'react';
import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  Archive,
  ArchiveRestore,
  Bold,
  ChatPlus,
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
import { useEscapeLayer } from '../../components/ui/useEscapeLayer';
import { WindowBar } from '../../components/ui/WindowBar';
import { useStoreSelector } from '../../hooks/useStore';
import { viewRowLeadPx } from '../tabs/tabStrip';
import { cn } from '../../components/ui/cn';
import { DocConflict, DocStatus } from '../../components/documents/DocPage';
import { namedAs } from '../../components/documents/docSession';
import { SpreadsheetGrid } from '../../components/documents/SpreadsheetGrid';
import { parseCsvToGrid, serializeGridToCsv, type CellAlign, type CellFormat } from './sheetEngine';
import { ArtifactWayOut } from './ArtifactWayOut';
import { formatRelativeTime, triggerDownload } from './libraryFormat';
import { BLANK_TITLES } from './removeUnusedArtifact';
import { reportFailure, useLibraryDoc } from './useLibraryDoc';

interface SheetStudioViewProps {
  artifact: ArtifactRecord;
  detail: ArtifactContentResponse;
  overView: boolean;
  onBack: () => void;
  onUpdate: (patch: { id: string; pinned?: boolean; archived?: boolean }) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
  onAddToChat: (artifact: ArtifactRecord, content?: string) => void;
  downloadUrl: string | null;
}

export function SheetStudioView({
  artifact,
  detail,
  overView,
  onBack,
  onUpdate,
  onDelete,
  onAddToChat,
  downloadUrl,
}: SheetStudioViewProps) {
  const { id } = artifact;
  const windowLead = useStoreSelector(viewRowLeadPx);
  const moreBtnRef = useRef<HTMLButtonElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const isTsv =
    artifact.ext.toLowerCase() === '.tsv' || artifact.mimeType === 'text/tab-separated-values';
  const delimiter: ',' | '\t' = isTsv ? '\t' : ',';

  const { session, doc, savedBefore, attachment } = useLibraryDoc(artifact, detail);
  const { title, text, theirs } = doc;
  const [showsTheirs, setShowsTheirs] = useState(false);
  const theirGrid = useMemo(
    () =>
      showsTheirs && theirs ? parseCsvToGrid(theirs.text, undefined, undefined, delimiter) : null,
    [showsTheirs, theirs, delimiter],
  );

  // The cells `text` holds, with the empty rows and columns its CSV leaves out.
  const [sheet, setSheet] = useState(() => ({
    text,
    grid: parseCsvToGrid(text, undefined, undefined, delimiter),
  }));
  // Someone else's copy was taken in.
  if (sheet.text !== text)
    setSheet({ text, grid: parseCsvToGrid(text, undefined, undefined, delimiter) });
  const { grid } = sheet;
  const editGrid = (next: string[][]) => {
    const edited = serializeGridToCsv(next, delimiter);
    setSheet({ text: edited, grid: next });
    session.edit({ text: edited });
  };

  const [selected, setSelected] = useState<{ row: number; col: number }>({ row: 0, col: 0 });
  const [editing, setEditing] = useState(false);
  const [formats, setFormats] = useState<Record<string, CellFormat>>({});
  const [moreOpen, setMoreOpen] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  useEscapeLayer(confirmDelete, () => {
    setConfirmDelete(false);
  });

  const addToChat = () => {
    reportFailure(
      attachment().then((added) => {
        onAddToChat(...added);
      }),
    );
  };

  const remove = async () => {
    await onDelete(id);
    session.discard();
    onBack();
  };

  const colCount = grid[0]?.length ?? 10;
  const activeKey = `${String(selected.row)}:${String(selected.col)}`;
  const activeFormat = formats[activeKey] ?? {};

  const setCellValue = (row: number, col: number, value: string) => {
    editGrid(
      grid.map((cells, r) =>
        r === row ? cells.map((cell, c) => (c === col ? value : cell)) : cells,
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
    editGrid([...grid, new Array<string>(colCount).fill('')]);
  };

  const addCol = () => {
    editGrid(grid.map((row) => [...row, '']));
  };

  const importCsvFile = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    const imported = await file.text();
    const importDelimiter = /\.tsv$/i.test(file.name)
      ? '\t'
      : /\.csv$/i.test(file.name)
        ? ','
        : undefined;
    editGrid(parseCsvToGrid(imported, undefined, undefined, importDelimiter));
    if (title === BLANK_TITLES.doc || title === BLANK_TITLES.table)
      session.edit({ title: file.name.replace(/\.(csv|tsv)$/i, '') });
  };

  const AlignIcon =
    activeFormat.align === 'center'
      ? AlignCenter
      : activeFormat.align === 'right'
        ? AlignRight
        : AlignLeft;

  return (
    <div
      className="flex h-full min-h-0 flex-col bg-bg"
      onKeyDown={(event) => {
        if (event.key !== 's' || !(event.metaKey || event.ctrlKey)) return;
        event.preventDefault();
        void session.flush();
      }}
    >
      <WindowBar lead={overView ? null : windowLead} className="justify-between">
        <div className="flex min-w-0 items-center gap-2">
          <ArtifactWayOut overView={overView} onBack={onBack} />
          <input
            type="text"
            aria-label="Sheet title"
            value={title}
            placeholder="Untitled sheet"
            onChange={(event) => {
              session.edit({ title: event.target.value });
            }}
            className="w-52 truncate rounded-sm bg-transparent px-1.5 py-0.5 text-body-strong text-primary hover:bg-surface focus:bg-surface focus:outline-none"
          />
          <DocStatus session={session} idle={formatRelativeTime(artifact.updatedAt)} />
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          <Tooltip label="Attach this sheet to your chat" placement="bottom">
            <Button variant="secondary" size="sm" icon={ChatPlus} onClick={addToChat}>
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
                  reportFailure(
                    savedBefore('exporting it').then((saved) => {
                      triggerDownload(
                        downloadUrl,
                        `${saved.title.replace(/\s+/g, '-')}${isTsv ? '.tsv' : '.csv'}`,
                      );
                    }),
                  );
                }}
              >
                {isTsv ? 'Export TSV' : 'Export CSV'}
              </Menu.Item>
            )}
            <Menu.Item
              icon={artifact.pinned ? PinOff : Pin}
              onSelect={() => {
                reportFailure(onUpdate({ id, pinned: !artifact.pinned }));
              }}
            >
              {artifact.pinned ? 'Unpin' : 'Pin to top'}
            </Menu.Item>
            <Menu.Divider />
            <Menu.Item
              icon={artifact.archived ? ArchiveRestore : Archive}
              onSelect={() => {
                reportFailure(onUpdate({ id, archived: !artifact.archived }));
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
      </WindowBar>

      <input
        ref={fileInputRef}
        type="file"
        accept=".csv,.tsv,text/csv,text/tab-separated-values"
        className="hidden"
        onChange={(event) => {
          void importCsvFile(event);
        }}
      />

      <DocConflict
        session={session}
        showsTheirs={theirGrid !== null}
        onShowTheirs={setShowsTheirs}
      />

      {confirmDelete && (
        <div className="flex items-center justify-between gap-3 bg-danger-soft px-5 py-2.5 text-label text-danger">
          <span>Delete “{namedAs(title)}” permanently?</span>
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
                reportFailure(remove());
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
          grid={theirGrid ?? grid}
          readOnly={theirGrid !== null}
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
        <div
          className={cn(
            'pointer-events-none absolute inset-x-0 bottom-4 z-20 flex justify-center px-4 pb-1',
            theirGrid && 'hidden',
          )}
        >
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
                onClick={addToChat}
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
              disabled={theirGrid !== null}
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
