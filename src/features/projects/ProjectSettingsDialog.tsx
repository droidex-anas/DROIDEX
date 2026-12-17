import { useRef, useState } from 'react';
import type { ProjectView } from '@droidex/protocol';
import { Button } from '../../components/ui/Button';
import { Dialog, DialogActions, DialogBody, DialogTitle } from '../../components/ui/Dialog';
import { Field, Input } from '../../components/ui/Field';
import { archiveProject, renameProject } from './projectCommands';

type Busy = 'save' | 'archive' | null;

/* The Project's name, and archiving it. The lead's harness and model are the
   composer's to pick, and deleting lives in the Project's menu. */
export function ProjectSettingsDialog({
  project,
  onClose,
}: {
  project: ProjectView;
  onClose: () => void;
}) {
  const [name, setName] = useState(project.name);
  const [busy, setBusy] = useState<Busy>(null);
  const [error, setError] = useState<string>();
  const nameRef = useRef<HTMLInputElement>(null);
  const archived = project.archivedAt !== undefined;
  const renamed = name.trim() !== project.name;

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
          if (busy === null && name.trim() && renamed)
            void run('save', () => renameProject(project.id, name.trim()));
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
          {error && (
            <p role="alert" className="text-body text-danger">
              {error}
            </p>
          )}
        </DialogBody>
        <DialogActions>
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
            disabled={busy !== null || !name.trim() || !renamed}
          >
            Save
          </Button>
        </DialogActions>
      </form>
    </Dialog>
  );
}
