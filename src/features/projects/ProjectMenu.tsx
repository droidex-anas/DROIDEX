import { useRef, useState } from 'react';
import { Ellipsis, FolderOpen, Settings, Trash } from '@droidex/icons';
import type { ProjectView } from '@droidex/protocol';
import { openProject } from '../../lib/desktop';
import { toast } from '../../lib/toast';
import { Button } from '../../components/ui/Button';
import { Dialog, DialogActions, DialogTitle } from '../../components/ui/Dialog';
import { Menu } from '../../components/ui/Menu';
import { Tooltip } from '../../components/ui/Tooltip';
import { deleteProject } from './projectCommands';
import { ProjectSettingsDialog } from './ProjectSettingsDialog';

/* The Project's "…" menu: its settings, its folder on disk, and deleting it,
   which asks first. */
export function ProjectMenu({ project }: { project: ProjectView }) {
  const anchor = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [dialog, setDialog] = useState<'settings' | 'delete' | null>(null);
  const closeDialog = () => {
    setDialog(null);
  };

  return (
    <>
      <Tooltip label="Project options">
        <Button
          ref={anchor}
          variant="ghost"
          size="sm"
          icon={Ellipsis}
          aria-label="Project options"
          aria-haspopup="menu"
          aria-expanded={open}
          onClick={() => {
            setOpen((shown) => !shown);
          }}
        />
      </Tooltip>
      <Menu
        open={open}
        onClose={() => {
          setOpen(false);
        }}
        anchorRef={anchor}
        label="Project options"
        placement="bottom-end"
        width={220}
      >
        <Menu.Item
          icon={Settings}
          onSelect={() => {
            setDialog('settings');
          }}
        >
          Settings…
        </Menu.Item>
        <Menu.Item
          icon={FolderOpen}
          onSelect={() => {
            openProject(project.folder, 'finder', 'codebase').catch((error: unknown) => {
              toast.error(
                `Couldn't open the project folder: ${error instanceof Error ? error.message : String(error)}`,
              );
            });
          }}
        >
          Open project folder
        </Menu.Item>
        <Menu.Divider />
        <Menu.Item
          icon={Trash}
          danger
          onSelect={() => {
            setDialog('delete');
          }}
        >
          Delete project…
        </Menu.Item>
      </Menu>
      {dialog === 'settings' && <ProjectSettingsDialog project={project} onClose={closeDialog} />}
      {dialog === 'delete' && <DeleteProjectDialog project={project} onClose={closeDialog} />}
    </>
  );
}

function DeleteProjectDialog({ project, onClose }: { project: ProjectView; onClose: () => void }) {
  const cancelRef = useRef<HTMLButtonElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  const remove = async () => {
    setBusy(true);
    setError(undefined);
    try {
      await deleteProject(project.id);
      onClose();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
      setBusy(false);
    }
  };

  return (
    <Dialog
      role="alertdialog"
      onClose={onClose}
      dismissible={!busy}
      initialFocusRef={cancelRef}
      aria-busy={busy}
    >
      <DialogTitle>Delete {project.name}?</DialogTitle>
      <p className="mt-3 text-body text-secondary">
        Its plan, briefs, handoffs and notes are deleted. Branches and pull requests its workers
        opened stay.
      </p>
      {error && (
        <p role="alert" className="mt-3 text-body text-danger">
          {error}
        </p>
      )}
      <DialogActions>
        <Button ref={cancelRef} variant="ghost" disabled={busy} onClick={onClose}>
          Cancel
        </Button>
        <Button variant="danger" loading={busy} disabled={busy} onClick={() => void remove()}>
          Delete project
        </Button>
      </DialogActions>
    </Dialog>
  );
}
