import { useEffect, useId, useRef, useState } from 'react';
import { ArrowLeft, FileText, Files, Pencil, RefreshCw } from '@droidex/icons';
import type { ProjectFileEntry } from '@droidex/protocol';
import { MessageBody } from '../../components/MessageBody';
import { Button } from '../../components/ui/Button';
import { EmptyState } from '../../components/ui/EmptyState';
import { PanelHeader } from '../../components/ui/PanelHeader';
import { Row } from '../../components/ui/Row';
import { Tooltip } from '../../components/ui/Tooltip';
import { listProjectFiles, readProjectFile, writeProjectFile } from './client';
import { useProjectRead } from './useProjectRead';

// DROIDEX renders LEAD.md from the Project record, so it refuses edits.
const READ_ONLY = new Set(['LEAD.md']);
const TOP_FILES = ['TEAM.md', 'PLAN.md', 'LEAD.md'];

/* The Project folder's files: the team's memory, the plan, each task's brief
   and handoff, and notes. Any of them but LEAD.md can be edited. */
export function FilesTab({
  projectId,
  version,
  openPath,
  onOpenPath,
}: {
  projectId: string;
  version: number;
  openPath: string | null;
  onOpenPath: (path: string | null) => void;
}) {
  const files = useProjectRead(projectId, version, listProjectFiles);

  if (openPath)
    return (
      <FileView
        key={openPath}
        projectId={projectId}
        path={openPath}
        onBack={() => {
          onOpenPath(null);
          files.retry();
        }}
      />
    );

  const sorted = [...(files.value ?? [])].sort(byPlace);
  return (
    <div className="flex flex-col">
      <PanelHeader title="Project folder">
        <Tooltip label="Refresh">
          <Button
            variant="ghost"
            size="sm"
            icon={RefreshCw}
            aria-label="Refresh files"
            disabled={files.loading}
            onClick={files.retry}
          />
        </Tooltip>
      </PanelHeader>
      {files.error && (
        <div role="alert" className="flex items-center gap-2 px-4 py-2 text-body text-danger">
          <span className="min-w-0 flex-1">Couldn&apos;t list files: {files.error}</span>
          <Button size="sm" onClick={files.retry}>
            Retry
          </Button>
        </div>
      )}
      {files.value === undefined ? (
        !files.error && <p className="px-4 py-2 text-body text-muted">Loading files…</p>
      ) : sorted.length === 0 ? (
        <EmptyState
          icon={Files}
          title="No files yet"
          description="The lead writes the team's files as it plans."
        />
      ) : (
        <ul className="flex flex-col px-2 pb-3">
          {sorted.map((file) => (
            <li key={file.path}>
              <Row
                icon={<FileText className="size-icon-md" />}
                label={<FilePath path={file.path} />}
                onClick={() => {
                  onOpenPath(file.path);
                }}
              />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function FilePath({ path }: { path: string }) {
  const slash = path.lastIndexOf('/');
  if (slash < 0) return path;
  return (
    <>
      <span className="text-muted">{path.slice(0, slash + 1)}</span>
      {path.slice(slash + 1)}
    </>
  );
}

interface Loaded {
  content: string;
  version: string;
}

/** The text being edited and the version it started from, which a save must still match. */
interface Draft {
  text: string;
  baseVersion: string;
}

function FileView({
  projectId,
  path,
  onBack,
}: {
  projectId: string;
  path: string;
  onBack: () => void;
}) {
  const [file, setFile] = useState<Loaded | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const backRef = useRef<HTMLButtonElement>(null);
  const editorRef = useRef<HTMLTextAreaElement>(null);
  const editorId = useId();
  const readOnly = READ_ONLY.has(path);
  const editing = draft !== null;

  useEffect(() => {
    let current = true;
    setLoadError(null);
    readProjectFile(projectId, path).then(
      (reply) => {
        if (current) setFile({ content: reply.content, version: reply.version });
      },
      (error: unknown) => {
        if (current) setLoadError(error instanceof Error ? error.message : String(error));
      },
    );
    return () => {
      current = false;
    };
  }, [projectId, path, attempt]);

  useEffect(() => {
    (editing ? editorRef : backRef).current?.focus({ preventScroll: true });
  }, [editing]);

  const save = async () => {
    if (draft === null || saving) return;
    setSaving(true);
    setSaveError(null);
    try {
      const reply = await writeProjectFile(projectId, path, draft.text, draft.baseVersion);
      setFile({ content: reply.content, version: reply.version });
      setDraft(null);
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : String(error));
    } finally {
      setSaving(false);
    }
  };

  // Until the read returns there is nothing current to edit.
  const reload = () => {
    setDraft(null);
    setFile(null);
    setSaveError(null);
    setAttempt((count) => count + 1);
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <PanelHeader
        className="pl-1.5"
        leading={
          <Button
            ref={backRef}
            variant="ghost"
            size="sm"
            icon={ArrowLeft}
            aria-label="Back to files"
            disabled={saving}
            onClick={onBack}
          />
        }
        title={path}
      >
        {draft === null ? (
          !readOnly &&
          file && (
            <Button
              variant="ghost"
              size="sm"
              icon={Pencil}
              onClick={() => {
                setDraft({ text: file.content, baseVersion: file.version });
              }}
            >
              Edit
            </Button>
          )
        ) : (
          <>
            <Button
              variant="ghost"
              size="sm"
              disabled={saving}
              onClick={() => {
                setDraft(null);
                setSaveError(null);
              }}
            >
              Cancel
            </Button>
            <Button
              variant="primary"
              size="sm"
              loading={saving}
              disabled={saving || draft.text === file?.content}
              onClick={() => {
                void save();
              }}
            >
              Save
            </Button>
          </>
        )}
      </PanelHeader>
      {readOnly && (
        <p className="shrink-0 px-4 pb-2 text-caption text-muted">
          DROIDEX writes this file from the project&apos;s settings and plan.
        </p>
      )}
      {saveError && (
        <div
          role="alert"
          className="flex shrink-0 items-center gap-2 px-4 pb-2 text-body text-danger"
        >
          <span className="min-w-0 flex-1">{saveError}</span>
          <Button size="sm" onClick={reload}>
            Reload
          </Button>
        </div>
      )}
      {loadError ? (
        <div role="alert" className="flex items-center gap-2 px-4 py-2 text-body text-danger">
          <span className="min-w-0 flex-1">
            Couldn&apos;t open {path}: {loadError}
          </span>
          <Button size="sm" onClick={reload}>
            Retry
          </Button>
        </div>
      ) : !file ? (
        <p className="px-4 py-2 text-body text-muted">Opening {path}…</p>
      ) : draft === null ? (
        <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-4 text-body">
          <MessageBody text={file.content} live={false} />
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col px-3 pb-3">
          <label htmlFor={editorId} className="sr-only">
            {path}
          </label>
          <textarea
            id={editorId}
            ref={editorRef}
            value={draft.text}
            spellCheck={false}
            disabled={saving}
            onChange={(event) => {
              setDraft({ ...draft, text: event.target.value });
            }}
            onKeyDown={(event) => {
              if (event.key === 's' && (event.metaKey || event.ctrlKey)) {
                event.preventDefault();
                void save();
              }
            }}
            className="min-h-0 flex-1 resize-none rounded-md bg-field px-3 py-2 font-mono text-body text-primary focus:outline-none"
          />
        </div>
      )}
    </div>
  );
}

function byPlace(a: ProjectFileEntry, b: ProjectFileEntry): number {
  return (
    place(a.path) - place(b.path) || a.path.localeCompare(b.path, undefined, { numeric: true })
  );
}

function place(path: string): number {
  const top = TOP_FILES.indexOf(path);
  if (top >= 0) return top;
  return path.startsWith('tasks/') ? TOP_FILES.length : TOP_FILES.length + 1;
}
