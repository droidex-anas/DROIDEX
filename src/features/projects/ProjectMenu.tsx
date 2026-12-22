import { useRef, useState, type RefObject } from 'react';
import { Archive, ArchiveRestore, Ellipsis, FolderOpen, Settings, Trash } from '@droidex/icons';
import type { ProjectView } from '@droidex/protocol';
import { useBusyAction } from '../../hooks/useBusyAction';
import { useStoreApi, useStoreDispatch, type AppState } from '../../hooks/useStore';
import { openProject } from '../../lib/desktop';
import { toast } from '../../lib/toast';
import { Button } from '../../components/ui/Button';
import { Dialog, DialogActions, DialogTitle } from '../../components/ui/Dialog';
import { Menu } from '../../components/ui/Menu';
import { Tooltip } from '../../components/ui/Tooltip';
import type { AnchorPoint } from '../../components/ui/usePopoverPosition';
import { livePage, tabPage } from '../tabs/tabStrip';
import { readProjects } from './client';
import { archiveProject, deleteProject } from './projectCommands';
import { ProjectSettingsDialog } from './ProjectSettingsDialog';

/** What the menu opens: the settings, or the question before archiving (or
    unarchiving) or deleting the Project. */
export type ProjectDialogKind = 'settings' | 'archive' | 'delete';

/* The open Project's "…" button and its menu. */
export function ProjectMenu({ project }: { project: ProjectView }) {
  const anchor = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [dialog, setDialog] = useState<ProjectDialogKind | null>(null);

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
      <ProjectActionsMenu
        project={project}
        open={open}
        anchorRef={anchor}
        onClose={() => {
          setOpen(false);
        }}
        onChoose={setDialog}
      />
      {dialog && (
        <ProjectDialog
          project={project}
          kind={dialog}
          onClose={() => {
            setDialog(null);
          }}
        />
      )}
    </>
  );
}

/* A Project's actions, under a "…" button or at a right-click: its settings,
   its folder on disk, archiving it and deleting it. */
export function ProjectActionsMenu({
  project,
  open,
  anchorRef,
  anchorPoint,
  onClose,
  onChoose,
}: {
  project: ProjectView;
  open: boolean;
  anchorRef: RefObject<HTMLElement | null>;
  anchorPoint?: AnchorPoint;
  onClose: () => void;
  onChoose: (kind: ProjectDialogKind) => void;
}) {
  const archived = project.archivedAt !== undefined;
  return (
    <Menu
      open={open}
      onClose={onClose}
      anchorRef={anchorRef}
      anchorPoint={anchorPoint}
      label="Project options"
      placement={anchorPoint ? 'bottom-start' : 'bottom-end'}
      width={220}
      onContextMenu={(event) => {
        event.preventDefault();
      }}
    >
      <Menu.Item
        icon={Settings}
        onSelect={() => {
          onChoose('settings');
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
      <Menu.Item
        icon={archived ? ArchiveRestore : Archive}
        onSelect={() => {
          onChoose('archive');
        }}
      >
        {archived ? 'Unarchive project…' : 'Archive project…'}
      </Menu.Item>
      <Menu.Divider />
      <Menu.Item
        icon={Trash}
        danger
        onSelect={() => {
          onChoose('delete');
        }}
      >
        Delete project…
      </Menu.Item>
    </Menu>
  );
}

export function ProjectDialog({
  project,
  kind,
  onClose,
}: {
  project: ProjectView;
  kind: ProjectDialogKind;
  onClose: () => void;
}) {
  if (kind === 'settings') return <ProjectSettingsDialog project={project} onClose={onClose} />;
  return <ConfirmProjectDialog project={project} kind={kind} onClose={onClose} />;
}

function confirmation(project: ProjectView, kind: 'archive' | 'delete') {
  if (kind === 'delete')
    return {
      title: `Delete ${project.name}?`,
      body: 'Its lead and workers stop, its chats no longer show in DROIDEX, and its plan, briefs, handoffs and notes are deleted. Its branches, worktrees and pull requests stay.',
      action: 'Delete project',
      run: () => deleteProject(project.id),
    };
  if (project.archivedAt === undefined)
    return {
      title: `Archive ${project.name}?`,
      body: 'Its lead and workers stop, and messages the lead has not read yet are dropped. Its plan, notes and chats stay.',
      action: 'Archive project',
      run: () => archiveProject(project.id, true),
    };
  return {
    title: `Unarchive ${project.name}?`,
    body: 'It moves back to Projects, and you can message the lead again.',
    action: 'Unarchive project',
    run: () => archiveProject(project.id, false),
  };
}

function projectTab(state: AppState, projectId: string) {
  const live = livePage(state);
  return state.tabStrip.tabs.find((tab) => {
    const page = tabPage(state.tabStrip, tab, live);
    return page.kind === 'project' && page.projectId === projectId;
  });
}

function ConfirmProjectDialog({
  project,
  kind,
  onClose,
}: {
  project: ProjectView;
  kind: 'archive' | 'delete';
  onClose: () => void;
}) {
  const store = useStoreApi();
  const dispatch = useStoreDispatch();
  const cancelRef = useRef<HTMLButtonElement>(null);
  const { busy, run } = useBusyAction();
  const [error, setError] = useState<string>();
  // Asked once: a snapshot mid-request would turn Archive into Unarchive.
  const [question] = useState(() => confirmation(project, kind));

  const confirm = async () => {
    setError(undefined);
    try {
      await question.run();
    } catch (failure) {
      const message = failure instanceof Error ? failure.message : String(failure);
      const deleted =
        kind === 'delete' && !readProjects().projects.some(({ id }) => id === project.id);
      if (!deleted) {
        setError(message);
        return;
      }
      // The Project is gone but its folder is not, and the header's dialog
      // went with the Project, so the failure cannot show here.
      toast.error(`Couldn't finish deleting ${project.name}: ${message}`);
    }
    if (kind === 'delete') {
      const tab = projectTab(store.getState(), project.id);
      if (tab) dispatch({ type: 'CLOSE_TAB', tabId: tab.id });
    }
    onClose();
  };

  return (
    <Dialog
      role="alertdialog"
      onClose={onClose}
      dismissible={!busy}
      initialFocusRef={cancelRef}
      aria-describedby="project-confirm-description"
      aria-busy={busy}
    >
      <DialogTitle>{question.title}</DialogTitle>
      <p id="project-confirm-description" className="mt-3 text-body text-secondary">
        {question.body}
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
        {/* Stays focusable while busy, so focus is not lost behind the dialog.
            The spinner hides the label, so the button names itself. */}
        <Button
          variant={kind === 'delete' ? 'danger' : 'primary'}
          loading={busy}
          aria-disabled={busy}
          aria-label={question.action}
          onClick={() => {
            void run(confirm);
          }}
        >
          {question.action}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
