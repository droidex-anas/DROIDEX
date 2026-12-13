import { useEffect, useRef, useState } from 'react';
import type { ProjectView } from '@droidex/protocol';
import { Button } from '../../components/ui/Button';
import { Dialog, DialogActions, DialogBody, DialogTitle } from '../../components/ui/Dialog';
import { Field, Input } from '../../components/ui/Field';
import {
  archiveProject,
  deleteProject,
  renameProject,
  setProjectLead,
  type ProjectLeadChoice,
} from './client';
import { LeadPicker } from './LeadPicker';

type Busy = 'save' | 'archive' | 'delete' | null;

export function ProjectSettingsDialog({
  project,
  onClose,
}: {
  project: ProjectView;
  onClose: () => void;
}) {
  const [name, setName] = useState(project.name);
  const [lead, setLead] = useState<ProjectLeadChoice>(
    project.lead.modelId
      ? { provider: project.lead.provider, modelId: project.lead.modelId }
      : { provider: project.lead.provider },
  );
  const [busy, setBusy] = useState<Busy>(null);
  const [error, setError] = useState<string>();
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const nameRef = useRef<HTMLInputElement>(null);
  const cancelDeleteRef = useRef<HTMLButtonElement>(null);
  const deleteRef = useRef<HTMLButtonElement>(null);
  const confirmed = useRef(false);
  const archived = project.archivedAt !== undefined;
  const renamed = name.trim() !== project.name;
  const leadChanged =
    lead.provider !== project.lead.provider || lead.modelId !== project.lead.modelId;

  const run = async (kind: Exclude<Busy, null>, work: () => Promise<void>) => {
    setBusy(kind);
    setError(undefined);
    try {
      await work();
      onClose();
    } catch (runError) {
      setError(runError instanceof Error ? runError.message : String(runError));
      setBusy(null);
    }
  };

  // Both steps share one mounted Dialog, which places focus only when it opens.
  useEffect(() => {
    if (confirmingDelete) cancelDeleteRef.current?.focus({ preventScroll: true });
    else if (confirmed.current) deleteRef.current?.focus({ preventScroll: true });
    confirmed.current = confirmingDelete;
  }, [confirmingDelete]);

  const save = () =>
    run('save', async () => {
      if (renamed) await renameProject(project.id, name.trim());
      if (leadChanged) await setProjectLead(project.id, lead);
    });

  if (confirmingDelete)
    return (
      <Dialog
        role="alertdialog"
        onClose={() => {
          setConfirmingDelete(false);
        }}
        dismissible={busy === null}
        initialFocusRef={cancelDeleteRef}
        aria-busy={busy !== null}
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
          <Button
            ref={cancelDeleteRef}
            variant="ghost"
            disabled={busy !== null}
            onClick={() => {
              setConfirmingDelete(false);
            }}
          >
            Cancel
          </Button>
          <Button
            variant="danger"
            loading={busy === 'delete'}
            disabled={busy !== null}
            onClick={() => void run('delete', () => deleteProject(project.id))}
          >
            Delete project
          </Button>
        </DialogActions>
      </Dialog>
    );

  return (
    <Dialog
      size="form"
      onClose={onClose}
      dismissible={busy === null}
      initialFocusRef={nameRef}
      aria-busy={busy !== null}
    >
      <form
        className="flex min-h-0 flex-col"
        onSubmit={(event) => {
          event.preventDefault();
          if (busy === null && name.trim() && (renamed || leadChanged)) void save();
        }}
      >
        <DialogTitle>Project settings</DialogTitle>
        <DialogBody className="flex flex-col gap-4">
          <Field label="Name">
            <Input
              ref={nameRef}
              value={name}
              maxLength={200}
              onChange={(event) => {
                setName(event.target.value);
              }}
            />
          </Field>
          <div className="flex flex-col gap-1.5">
            <LeadPicker value={lead} onChange={setLead} />
            <p className="text-caption text-muted">
              A new lead takes over in a fresh chat on its next turn, reading the plan and the
              team&apos;s files.
            </p>
          </div>
          {error && (
            <p role="alert" className="text-body text-danger">
              {error}
            </p>
          )}
        </DialogBody>
        <DialogActions>
          <Button
            ref={deleteRef}
            variant="danger"
            disabled={busy !== null}
            onClick={() => {
              setError(undefined);
              setConfirmingDelete(true);
            }}
          >
            Delete
          </Button>
          <Button
            variant="ghost"
            loading={busy === 'archive'}
            disabled={busy !== null}
            onClick={() => void run('archive', () => archiveProject(project.id, !archived))}
          >
            {archived ? 'Unarchive' : 'Archive'}
          </Button>
          <span className="flex-1" />
          <Button variant="ghost" disabled={busy !== null} onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="submit"
            variant="primary"
            loading={busy === 'save'}
            disabled={busy !== null || !name.trim() || !(renamed || leadChanged)}
          >
            Save
          </Button>
        </DialogActions>
      </form>
    </Dialog>
  );
}
