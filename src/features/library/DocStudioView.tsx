// Full-bleed editorial document studio matching DROIDEX's distraction-free
// writing flow: aligned top chrome, left-margin heading outline, frameless
// title + live markdown canvas matched to DROIDEX prose typography, and
// floating bottom formatting & font dock.

import {
  useDeferredValue,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type Ref,
} from 'react';
import {
  Archive,
  ArchiveRestore,
  Bold,
  ChatPlus,
  Check,
  Code,
  Download,
  Ellipsis,
  Heading1,
  Heading2,
  Heading3,
  History,
  Italic,
  Link,
  List,
  ListOrdered,
  ListTodo,
  Pin,
  PinOff,
  Plus,
  Quote,
  SquareCode,
  Table,
  Trash,
  Type,
} from '@droidex/icons';
import type { ArtifactContentResponse, ArtifactRecord } from '@droidex/protocol';
import type { CSSProperties } from 'react';
import {
  DOC_FONT_CLASS,
  DOC_FONT_LABEL,
  DOC_WIDTH_CLASS,
  extractMarkdownHeadings,
  useDocPreferences,
} from '../../components/documents/docPreferences';
import { DocumentViewControls } from '../../components/documents/DocumentViewControls';
import {
  MarkdownEditor,
  type MarkdownEditorHandle,
} from '../../components/markdown/MarkdownEditor';
import { Button } from '../../components/ui/Button';
import { Menu } from '../../components/ui/Menu';
import { Popover } from '../../components/ui/Popover';
import { Tooltip } from '../../components/ui/Tooltip';
import { useEscapeLayer } from '../../components/ui/useEscapeLayer';
import { cn } from '../../components/ui/cn';
import { useStoreSelector } from '../../hooks/useStore';
import { toast } from '../../lib/toast';
import { WINDOW_CONTROLS_LEAD_PX } from '../../lib/windowChrome';
import { ArtifactWayOut } from './ArtifactWayOut';
import { formatRelativeTime, triggerDownload } from './libraryFormat';

interface DocStudioViewProps {
  artifact: ArtifactRecord;
  detail: ArtifactContentResponse;
  closeRef?: Ref<() => void>;
  onBack: () => void;
  onSave: (patch: {
    id: string;
    title?: string;
    content?: string;
    pinned?: boolean;
    archived?: boolean;
    restoreVersion?: number;
  }) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
  onAddToChat: (artifact: ArtifactRecord, content?: string) => void;
  downloadUrl: string | null;
}

function countWords(text: string): number {
  const trimmed = text.trim();
  return trimmed ? trimmed.split(/\s+/).length : 0;
}

export function DocStudioView({
  artifact,
  detail,
  closeRef,
  onBack,
  onSave,
  onDelete,
  onAddToChat,
  downloadUrl,
}: DocStudioViewProps) {
  const editorRef = useRef<MarkdownEditorHandle>(null);
  const moreBtnRef = useRef<HTMLButtonElement>(null);
  const outlineBtnRef = useRef<HTMLButtonElement>(null);
  const headingBtnRef = useRef<HTMLButtonElement>(null);
  const listBtnRef = useRef<HTMLButtonElement>(null);
  const insertBtnRef = useRef<HTMLButtonElement>(null);
  const infoBtnRef = useRef<HTMLButtonElement>(null);

  const [title, setTitle] = useState(artifact.title);
  const [content, setContent] = useState(detail.content ?? '');
  const sidebarCollapsed = useStoreSelector((s) => s.sidebarCollapsed);
  const { prefs, canZoomOut, canZoomIn, zoomOut, zoomIn, resetZoom, cycleWidth, setFontStyle } =
    useDocPreferences();
  const [saving, setSaving] = useState(false);
  const [lastSavedAt, setLastSavedAt] = useState<number | null>(null);
  const [moreOpen, setMoreOpen] = useState(false);
  const [outlineOpen, setOutlineOpen] = useState(false);
  const [headingOpen, setHeadingOpen] = useState(false);
  const [listOpen, setListOpen] = useState(false);
  const [insertOpen, setInsertOpen] = useState(false);
  const [infoOpen, setInfoOpen] = useState(false);
  const [versionsOpen, setVersionsOpen] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  useEscapeLayer(confirmDelete, () => {
    setConfirmDelete(false);
  });
  const [confirmLeave, setConfirmLeave] = useState(false);

  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const activeArtifactIdRef = useRef(artifact.id);
  activeArtifactIdRef.current = artifact.id;
  const artifactGenerationRef = useRef(0);
  const hydratedArtifactId = useRef(artifact.id);
  const hydratedVersion = useRef(detail.version);
  const contentEditSeqRef = useRef(0);
  const titleEditSeqRef = useRef(0);
  const pendingRestoreRef = useRef<{ contentSeq: number; titleSeq: number } | null>(null);
  const [baseline, setBaseline] = useState(() => ({
    title: artifact.title,
    content: detail.content ?? '',
  }));
  const baselineRef = useRef(baseline);
  baselineRef.current = baseline;
  const latestTitleRef = useRef(title);
  latestTitleRef.current = title;
  const latestContentRef = useRef(content);
  latestContentRef.current = content;

  const handleTitleChange = (nextTitle: string) => {
    titleEditSeqRef.current += 1;
    setTitle(nextTitle);
  };

  const handleContentChange = (nextContent: string) => {
    contentEditSeqRef.current += 1;
    setContent(nextContent);
  };

  useEffect(() => {
    if (hydratedArtifactId.current !== artifact.id) {
      artifactGenerationRef.current += 1;
      hydratedArtifactId.current = artifact.id;
      hydratedVersion.current = detail.version;
      pendingRestoreRef.current = null;
      contentEditSeqRef.current = 0;
      titleEditSeqRef.current = 0;
      const loaded = detail.artifact.id === artifact.id ? (detail.content ?? '') : '';
      const nextBaseline = { title: artifact.title, content: loaded };
      baselineRef.current = nextBaseline;
      setBaseline(nextBaseline);
      setTitle(artifact.title);
      setContent(loaded);
      setSaving(false);
      setConfirmLeave(false);
      setConfirmDelete(false);
      setLastSavedAt(null);
      return;
    }
    const titleWasClean = latestTitleRef.current.trim() === baselineRef.current.title.trim();
    if (titleWasClean && latestTitleRef.current !== artifact.title) {
      setTitle(artifact.title);
    }
    if (baselineRef.current.title !== artifact.title) {
      const nextBaseline = { ...baselineRef.current, title: artifact.title };
      baselineRef.current = nextBaseline;
      setBaseline(nextBaseline);
    }
  }, [artifact.id, artifact.title, detail]);

  useEffect(() => {
    if (detail.artifact.id !== artifact.id || hydratedVersion.current === detail.version) return;
    hydratedVersion.current = detail.version;
    const loaded = detail.content ?? '';
    const pendingRestore = pendingRestoreRef.current;
    pendingRestoreRef.current = null;
    const canRestoreContent =
      pendingRestore !== null && contentEditSeqRef.current === pendingRestore.contentSeq;
    const canRestoreTitle =
      pendingRestore !== null && titleEditSeqRef.current === pendingRestore.titleSeq;
    const contentWasClean = latestContentRef.current === baselineRef.current.content;
    if (canRestoreContent || contentWasClean) {
      setContent(loaded);
    }
    if (canRestoreTitle) {
      setTitle(artifact.title);
    }
    const nextBaseline = {
      title: canRestoreTitle ? artifact.title : baselineRef.current.title,
      content: loaded,
    };
    baselineRef.current = nextBaseline;
    setBaseline(nextBaseline);
  }, [artifact.id, artifact.title, detail]);

  const dirty = title.trim() !== baseline.title.trim() || content !== baseline.content;

  const isSameArtifactSession = (saveArtifactId: string, saveGen: number) =>
    mountedRef.current &&
    activeArtifactIdRef.current === saveArtifactId &&
    artifactGenerationRef.current === saveGen;

  const commitSave = async (nextTitle = title, nextContent = content): Promise<boolean> => {
    const saveArtifactId = artifact.id;
    const saveGen = artifactGenerationRef.current;
    const cleanTitle = nextTitle.trim() || 'Untitled';
    if (
      cleanTitle === baselineRef.current.title.trim() &&
      nextContent === baselineRef.current.content
    ) {
      return true;
    }
    setSaving(true);
    try {
      await onSave({
        id: saveArtifactId,
        title: cleanTitle,
        content: nextContent,
      });
      if (!isSameArtifactSession(saveArtifactId, saveGen)) return false;
      const nextBaseline = { title: cleanTitle, content: nextContent };
      baselineRef.current = nextBaseline;
      setBaseline(nextBaseline);
      setLastSavedAt(Date.now());
      return true;
    } catch (cause) {
      if (isSameArtifactSession(saveArtifactId, saveGen)) {
        toast.error(cause instanceof Error ? cause.message : 'Could not save document.');
      }
      return false;
    } finally {
      if (isSameArtifactSession(saveArtifactId, saveGen)) {
        setSaving(false);
      }
    }
  };

  const handleSaveAndLeave = async () => {
    const saveArtifactId = artifact.id;
    const saveGen = artifactGenerationRef.current;
    const startContentSeq = contentEditSeqRef.current;
    const startTitleSeq = titleEditSeqRef.current;
    const saved = await commitSave(title, content);
    if (!saved || !isSameArtifactSession(saveArtifactId, saveGen)) return;
    const hasNewEdits =
      contentEditSeqRef.current !== startContentSeq ||
      titleEditSeqRef.current !== startTitleSeq ||
      (latestTitleRef.current.trim() || 'Untitled') !== baselineRef.current.title.trim() ||
      latestContentRef.current !== baselineRef.current.content;
    if (hasNewEdits) {
      setConfirmLeave(false);
      return;
    }
    onBack();
  };

  const saveActionRef = useRef(() => {
    if (dirty && !saving) void commitSave(title, content);
  });
  saveActionRef.current = () => {
    if (dirty && !saving) void commitSave(title, content);
  };

  // Support Cmd/Ctrl+S anywhere in the document studio (including title input).
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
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

  const deferredContent = useDeferredValue(content);
  const headings = useMemo(() => extractMarkdownHeadings(deferredContent), [deferredContent]);
  const wordCount = useMemo(() => (infoOpen ? countWords(content) : 0), [infoOpen, content]);
  const charCount = content.length;

  const handleBack = () => {
    if (dirty) {
      setConfirmLeave(true);
      return;
    }
    onBack();
  };
  useImperativeHandle(closeRef, () => handleBack);

  return (
    <div className="flex h-full min-h-0 flex-col bg-bg">
      {/* Aligned top bar matching every Artifact Studio */}
      <header
        data-electron-drag-region
        style={sidebarCollapsed && !closeRef ? { paddingLeft: WINDOW_CONTROLS_LEAD_PX } : undefined}
        className="flex h-12 shrink-0 select-none items-center justify-between gap-4 bg-bg px-4"
      >
        <div className="flex min-w-0 items-center gap-2">
          <ArtifactWayOut overView={closeRef !== undefined} onBack={handleBack} />
          <span className="max-w-60 truncate text-body-strong text-primary">
            {title.trim() || 'Untitled'}
          </span>
          <span className="shrink-0 text-caption text-muted/60" aria-hidden="true">
            ·
          </span>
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

        <div className="flex shrink-0 items-center gap-2">
          {dirty && (
            <Tooltip label="Save new version (⌘S)" placement="bottom">
              <Button
                variant="primary"
                size="sm"
                icon={Check}
                loading={saving}
                onClick={() => {
                  void commitSave(title, content);
                }}
              >
                Save
              </Button>
            </Tooltip>
          )}
          <DocumentViewControls
            scale={prefs.scale}
            width={prefs.width}
            fontStyle={prefs.fontStyle}
            canZoomOut={canZoomOut}
            canZoomIn={canZoomIn}
            onZoomOut={zoomOut}
            onZoomIn={zoomIn}
            onResetZoom={resetZoom}
            onCycleWidth={cycleWidth}
            showWidth
            tooltipPlacement="bottom"
          />
          <Tooltip label="Attach to chat" placement="bottom">
            <Button
              variant="secondary"
              size="sm"
              icon={ChatPlus}
              onClick={() => {
                onAddToChat(artifact, content);
              }}
            >
              Add to chat
            </Button>
          </Tooltip>
          <Tooltip label="Delete document" placement="bottom">
            <Button
              variant="ghost"
              size="sm"
              icon={Trash}
              aria-label="Delete document"
              onClick={() => {
                setConfirmDelete(true);
              }}
            />
          </Tooltip>
          <Tooltip label="More actions" placement="bottom" disabled={moreOpen}>
            <Button
              ref={moreBtnRef}
              variant="ghost"
              size="sm"
              icon={Ellipsis}
              aria-label="Document actions"
              onClick={() => {
                setMoreOpen((prev) => !prev);
              }}
            />
          </Tooltip>
          <Menu
            open={moreOpen}
            anchorRef={moreBtnRef}
            label="Document actions"
            placement="bottom-end"
            width={220}
            onClose={() => {
              setMoreOpen(false);
            }}
          >
            <Menu.Item
              icon={artifact.pinned ? PinOff : Pin}
              onSelect={() => {
                void onSave({ id: artifact.id, pinned: !artifact.pinned });
              }}
            >
              {artifact.pinned ? 'Unpin' : 'Pin to top'}
            </Menu.Item>
            {detail.versions.length > 0 && (
              <Menu.Item
                icon={History}
                onSelect={() => {
                  setVersionsOpen((prev) => !prev);
                }}
              >
                Version history (v{artifact.currentVersion})
              </Menu.Item>
            )}
            {downloadUrl && (
              <Menu.Item
                icon={Download}
                onSelect={() => {
                  triggerDownload(
                    downloadUrl,
                    `${(title.trim() || 'document').replace(/\s+/g, '-')}.md`,
                  );
                }}
              >
                Export Markdown
              </Menu.Item>
            )}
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
              Delete document
            </Menu.Item>
          </Menu>
        </div>
      </header>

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
                void handleSaveAndLeave();
              }}
            >
              Save &amp; leave
            </Button>
          </div>
        </div>
      )}

      {confirmDelete && (
        <div className="flex items-center justify-between gap-3 bg-danger-soft px-5 py-2.5 text-label text-danger">
          <span>Delete “{title.trim() || 'Untitled'}” permanently?</span>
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

      {/* Main editorial body + optional version sidebar */}
      <div className="relative flex min-h-0 flex-1 overflow-hidden">
        {/* Quiet left-edge heading outline trigger */}
        <div className="hidden w-12 shrink-0 select-none flex-col items-center pt-6 sm:flex">
          <Tooltip label="Document outline" placement="right" disabled={outlineOpen}>
            <button
              ref={outlineBtnRef}
              type="button"
              aria-label="Document outline"
              onClick={() => {
                setOutlineOpen((prev) => !prev);
              }}
              className="flex cursor-pointer flex-col items-start gap-1.5 rounded-lg p-2 text-muted transition-colors duration-150 ease-out hover:bg-surface hover:text-primary"
            >
              {headings.length > 0 ? (
                headings
                  .slice(0, 8)
                  .map((h) => (
                    <span
                      key={`${String(h.line)}-${h.text}`}
                      className={cn(
                        'block h-0.5 rounded-full bg-current',
                        h.level === 1 ? 'w-4' : h.level === 2 ? 'w-3 opacity-75' : 'w-2 opacity-50',
                      )}
                    />
                  ))
              ) : (
                <>
                  <span className="block h-0.5 w-4 rounded-full bg-current" />
                  <span className="block h-0.5 w-3 rounded-full bg-current opacity-70" />
                  <span className="block h-0.5 w-2 rounded-full bg-current opacity-45" />
                </>
              )}
            </button>
          </Tooltip>
          <Popover
            open={outlineOpen}
            anchorRef={outlineBtnRef}
            label="Document outline"
            placement="right-start"
            width={240}
            onClose={() => {
              setOutlineOpen(false);
            }}
            className="p-2"
          >
            <div className="px-2 py-1 text-caption font-medium text-muted">Outline</div>
            {headings.length === 0 ? (
              <p className="px-2 py-2 text-caption text-muted">
                Add headings with # to build an outline.
              </p>
            ) : (
              <div className="max-h-72 space-y-0.5 overflow-y-auto">
                {headings.map((item) => (
                  <button
                    key={`${String(item.line)}-${item.text}`}
                    type="button"
                    onClick={() => {
                      editorRef.current?.scrollToLine(item.line);
                      setOutlineOpen(false);
                    }}
                    className={cn(
                      'block w-full cursor-pointer truncate rounded-md px-2 py-1.5 text-left text-label text-secondary transition-colors hover:bg-active hover:text-primary',
                      item.level === 2 && 'pl-4',
                      item.level === 3 && 'pl-6 text-caption',
                    )}
                  >
                    {item.text}
                  </button>
                ))}
              </div>
            )}
          </Popover>
        </div>

        {/* Scrollable centered editorial canvas */}
        <div
          className="min-h-0 flex-1 overflow-y-auto px-6 pb-28 pt-10 sm:px-10"
          onClick={(event) => {
            // Clicking empty space below the body focuses the editor smoothly like Notion.
            if (event.target === event.currentTarget) {
              editorRef.current?.focus();
            }
          }}
        >
          <div
            className={cn(
              'mx-auto select-text',
              DOC_WIDTH_CLASS[prefs.width],
              DOC_FONT_CLASS[prefs.fontStyle],
            )}
            style={{ '--doc-scale': String(prefs.scale) } as CSSProperties}
          >
            <input
              type="text"
              aria-label="Document title"
              value={title}
              placeholder="Title"
              onChange={(event) => {
                handleTitleChange(event.target.value);
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault();
                  editorRef.current?.focus();
                }
              }}
              style={{ fontSize: 'calc(var(--font-size-headline) * var(--doc-scale, 1))' }}
              className="mb-4 w-full bg-transparent text-headline text-primary placeholder:text-muted/45 focus:outline-none"
            />

            <MarkdownEditor
              ref={editorRef}
              label="Document content"
              value={content}
              onChange={handleContentChange}
              placeholder="Start typing…"
              variant="editorial"
              toolbar="none"
              minHeightPx={420}
              onSave={(next) => {
                void commitSave(title, next);
              }}
            />
          </div>
        </div>

        {/* Optional version history drawer */}
        {versionsOpen && (
          <aside className="flex w-72 shrink-0 flex-col bg-surface/75 shadow-lg">
            <div className="flex items-center justify-between px-4 py-3">
              <span className="text-body-strong text-primary">Version history</span>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  setVersionsOpen(false);
                }}
              >
                Close
              </Button>
            </div>
            <div className="h-px bg-divider/60" aria-hidden="true" />
            <div className="flex-1 space-y-2 overflow-y-auto p-3">
              {detail.versions.map((ver) => (
                <div
                  key={ver.id}
                  className="flex items-center justify-between gap-2 rounded-lg bg-elevated/60 px-3 py-2"
                >
                  <div className="min-w-0">
                    <div className="text-label font-medium tabular-nums text-primary">
                      v{ver.version}
                      {ver.version === artifact.currentVersion && (
                        <span className="ml-1.5 text-caption text-accent">Current</span>
                      )}
                    </div>
                    <div className="truncate text-caption text-muted">
                      {ver.note ?? formatRelativeTime(ver.createdAt)}
                    </div>
                  </div>
                  {ver.version !== artifact.currentVersion && (
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => {
                        const marker = {
                          contentSeq: contentEditSeqRef.current,
                          titleSeq: titleEditSeqRef.current,
                        };
                        pendingRestoreRef.current = marker;
                        void onSave({ id: artifact.id, restoreVersion: ver.version }).catch(() => {
                          if (pendingRestoreRef.current === marker) {
                            pendingRestoreRef.current = null;
                          }
                        });
                      }}
                    >
                      Restore
                    </Button>
                  )}
                </div>
              ))}
            </div>
          </aside>
        )}

        {/* Floating frosted bottom pill dock */}
        <div className="pointer-events-none absolute inset-x-0 bottom-5 z-20 flex select-none justify-center px-4">
          <div className="pointer-events-auto inline-flex items-center gap-1 rounded-full bg-raised/95 px-2 py-1.5 shadow-lg frosted-sm">
            <Tooltip label="Text & headings" placement="top" disabled={headingOpen}>
              <button
                ref={headingBtnRef}
                type="button"
                aria-label="Text and headings"
                onClick={() => {
                  setHeadingOpen((prev) => !prev);
                }}
                className="flex h-7 cursor-pointer items-center gap-1 rounded-full px-2 text-secondary transition-colors duration-150 ease-out hover:bg-active/70 hover:text-primary"
              >
                <Type className="size-3.5" aria-hidden="true" />
              </button>
            </Tooltip>
            <Menu
              open={headingOpen}
              anchorRef={headingBtnRef}
              label="Text and headings"
              placement="top-start"
              width={180}
              onClose={() => {
                setHeadingOpen(false);
              }}
            >
              <Menu.Item
                icon={Heading1}
                onSelect={() => {
                  editorRef.current?.applyFormat('heading1');
                }}
              >
                Heading 1
              </Menu.Item>
              <Menu.Item
                icon={Heading2}
                onSelect={() => {
                  editorRef.current?.applyFormat('heading2');
                }}
              >
                Heading 2
              </Menu.Item>
              <Menu.Item
                icon={Heading3}
                onSelect={() => {
                  editorRef.current?.applyFormat('heading3');
                }}
              >
                Heading 3
              </Menu.Item>
              <Menu.Divider />
              <Menu.Item
                icon={Bold}
                onSelect={() => {
                  editorRef.current?.applyFormat('bold');
                }}
              >
                Bold
              </Menu.Item>
              <Menu.Item
                icon={Italic}
                onSelect={() => {
                  editorRef.current?.applyFormat('italic');
                }}
              >
                Italic
              </Menu.Item>
              <Menu.Item
                icon={Code}
                onSelect={() => {
                  editorRef.current?.applyFormat('inlineCode');
                }}
              >
                Inline code
              </Menu.Item>
            </Menu>

            <Tooltip label="Lists" placement="top" disabled={listOpen}>
              <button
                ref={listBtnRef}
                type="button"
                aria-label="Lists"
                onClick={() => {
                  setListOpen((prev) => !prev);
                }}
                className="flex h-7 cursor-pointer items-center gap-1 rounded-full px-2 text-secondary transition-colors duration-150 ease-out hover:bg-active/70 hover:text-primary"
              >
                <List className="size-3.5" aria-hidden="true" />
              </button>
            </Tooltip>
            <Menu
              open={listOpen}
              anchorRef={listBtnRef}
              label="Lists"
              placement="top"
              width={175}
              onClose={() => {
                setListOpen(false);
              }}
            >
              <Menu.Item
                icon={List}
                onSelect={() => {
                  editorRef.current?.applyFormat('bulletList');
                }}
              >
                Bulleted list
              </Menu.Item>
              <Menu.Item
                icon={ListOrdered}
                onSelect={() => {
                  editorRef.current?.applyFormat('numberedList');
                }}
              >
                Numbered list
              </Menu.Item>
              <Menu.Item
                icon={ListTodo}
                onSelect={() => {
                  editorRef.current?.applyFormat('taskList');
                }}
              >
                Checklist
              </Menu.Item>
            </Menu>

            <Tooltip label="Insert block" placement="top" disabled={insertOpen}>
              <button
                ref={insertBtnRef}
                type="button"
                aria-label="Insert block"
                onClick={() => {
                  setInsertOpen((prev) => !prev);
                }}
                className="flex h-7 cursor-pointer items-center gap-1 rounded-full px-2 text-secondary transition-colors duration-150 ease-out hover:bg-active/70 hover:text-primary"
              >
                <Plus className="size-3.5" aria-hidden="true" />
              </button>
            </Tooltip>
            <Menu
              open={insertOpen}
              anchorRef={insertBtnRef}
              label="Insert block"
              placement="top"
              width={175}
              onClose={() => {
                setInsertOpen(false);
              }}
            >
              <Menu.Item
                icon={SquareCode}
                onSelect={() => {
                  editorRef.current?.applyFormat('codeBlock');
                }}
              >
                Code block
              </Menu.Item>
              <Menu.Item
                icon={Quote}
                onSelect={() => {
                  editorRef.current?.applyFormat('quote');
                }}
              >
                Quote
              </Menu.Item>
              <Menu.Item
                icon={Table}
                onSelect={() => {
                  editorRef.current?.applyFormat('table');
                }}
              >
                Table
              </Menu.Item>
              <Menu.Item
                icon={Link}
                onSelect={() => {
                  editorRef.current?.applyFormat('link');
                }}
              >
                Link
              </Menu.Item>
            </Menu>

            <Tooltip label="Word count & font style" placement="top" disabled={infoOpen}>
              <button
                ref={infoBtnRef}
                type="button"
                aria-label="Document stats and font styles"
                onClick={() => {
                  setInfoOpen((prev) => !prev);
                }}
                className="flex h-7 cursor-pointer items-center justify-center rounded-full px-2 text-secondary transition-colors duration-150 ease-out hover:bg-active/70 hover:text-primary"
              >
                <Ellipsis className="size-3.5" aria-hidden="true" />
              </button>
            </Tooltip>
            <Popover
              open={infoOpen}
              anchorRef={infoBtnRef}
              label="Document stats and font styles"
              placement="top"
              width={230}
              onClose={() => {
                setInfoOpen(false);
              }}
              className="space-y-2.5 p-3"
            >
              <div className="space-y-0.5 text-caption tabular-nums text-muted">
                <div>
                  {wordCount.toLocaleString()} {wordCount === 1 ? 'word' : 'words'}
                </div>
                <div>
                  {charCount.toLocaleString()} {charCount === 1 ? 'character' : 'characters'}
                </div>
              </div>
              <div className="h-px bg-divider/60" aria-hidden="true" />
              <div>
                <div className="mb-1.5 text-caption font-medium text-muted">Font style</div>
                <div className="space-y-0.5">
                  {(['sans', 'serif', 'mono'] as const).map((style) => (
                    <button
                      key={style}
                      type="button"
                      onClick={() => {
                        setFontStyle(style);
                      }}
                      className={cn(
                        'flex w-full cursor-pointer items-center justify-between rounded-md px-2 py-1.5 text-label transition-colors hover:bg-active',
                        DOC_FONT_CLASS[style],
                        prefs.fontStyle === style ? 'bg-active/60 text-primary' : 'text-secondary',
                      )}
                    >
                      <span>{DOC_FONT_LABEL[style]}</span>
                      {prefs.fontStyle === style && (
                        <Check className="size-3.5 text-accent" aria-hidden="true" />
                      )}
                    </button>
                  ))}
                </div>
              </div>
            </Popover>

            <div className="mx-1 h-4 w-px bg-divider" aria-hidden="true" />

            <Tooltip label="Attach document to chat" placement="top">
              <button
                type="button"
                onClick={() => {
                  onAddToChat(artifact, content);
                }}
                className="flex h-7 cursor-pointer items-center gap-1.5 rounded-full bg-surface px-3 text-caption font-medium text-primary transition-colors duration-150 ease-out hover:bg-active"
              >
                <ChatPlus className="size-3.5" aria-hidden="true" />
                <span>Add to chat</span>
              </button>
            </Tooltip>
          </div>
        </div>
      </div>
    </div>
  );
}
