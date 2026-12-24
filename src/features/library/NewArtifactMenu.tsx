import { useRef, useState, type ChangeEvent } from 'react';
import { ChevronDown, DesignCanvas, FileText, Table, Upload } from '@droidex/icons';
import type { ArtifactKind, ArtifactRecord } from '@droidex/protocol';
import { Button } from '../../components/ui/Button';
import { Menu } from '../../components/ui/Menu';
import { Tooltip } from '../../components/ui/Tooltip';
import { toast } from '../../lib/toast';
import { useOpenCanvas } from '../canvas/useOpenCanvas';
import { createLibraryArtifact } from './libraryClient';

function uploadedKind(fileName: string, mimeType: string): ArtifactKind {
  if (/\.(csv|tsv)$/i.test(fileName) || mimeType === 'text/csv') return 'table';
  if (/\.(md|markdown|txt)$/i.test(fileName)) return 'doc';
  return 'file';
}

/** The New button: a blank doc or sheet, a design, or a file from disk. */
export function NewArtifactMenu({
  project,
  onCreated,
}: {
  /** The project new files are saved in, on that project's page. */
  project?: { id: string; name: string };
  /** Settles once the Library shows the new file. */
  onCreated: (artifact: ArtifactRecord) => Promise<void>;
}) {
  const { startCanvasChat } = useOpenCanvas();
  const buttonRef = useRef<HTMLButtonElement>(null);
  const uploadRef = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [creating, setCreating] = useState(false);

  const create = async (
    failure: string,
    read: () => Promise<Parameters<typeof createLibraryArtifact>[0]>,
  ) => {
    setCreating(true);
    try {
      const created = await createLibraryArtifact({
        ...(await read()),
        ...(project ? { projectId: project.id, projectTitle: project.name } : {}),
      });
      await onCreated(created);
      return created;
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : failure);
      return null;
    } finally {
      setCreating(false);
    }
  };

  const createBlank = (kind: 'doc' | 'table') => {
    const title = kind === 'doc' ? 'Untitled' : 'Untitled sheet';
    void create('Could not create the file.', () => Promise.resolve({ title, kind, content: '' }));
  };

  const upload = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    const created = await create('Could not upload the file.', async () => ({
      title: file.name.replace(/\.[^.]+$/, '') || file.name,
      kind: uploadedKind(file.name, file.type),
      content: await file.text(),
      mimeType: file.type || undefined,
    }));
    if (created) toast.success(`Added “${created.title}” to ${project?.name ?? 'Library'}`);
  };

  return (
    <>
      <Tooltip
        label="Create a doc, sheet, design, or upload a file"
        placement="bottom"
        disabled={open}
      >
        <Button
          ref={buttonRef}
          variant="primary"
          loading={creating}
          aria-haspopup="menu"
          aria-expanded={open}
          onClick={() => {
            setOpen((prev) => !prev);
          }}
        >
          <span className="inline-flex items-center gap-1.5">
            New
            <ChevronDown className="size-icon-sm opacity-80" aria-hidden="true" />
          </span>
        </Button>
      </Tooltip>
      <Menu
        open={open}
        anchorRef={buttonRef}
        label="Create new artifact"
        placement="bottom-end"
        width={210}
        onClose={() => {
          setOpen(false);
        }}
      >
        <Menu.Item
          icon={FileText}
          onSelect={() => {
            createBlank('doc');
          }}
        >
          Doc
        </Menu.Item>
        <Menu.Item
          icon={Table}
          onSelect={() => {
            createBlank('table');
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
            uploadRef.current?.click();
          }}
        >
          Upload file…
        </Menu.Item>
      </Menu>
      <input
        ref={uploadRef}
        type="file"
        accept=".md,.markdown,.txt,.csv,.tsv,.json,.yaml,.yml"
        className="hidden"
        onChange={(event) => {
          void upload(event);
        }}
      />
    </>
  );
}
