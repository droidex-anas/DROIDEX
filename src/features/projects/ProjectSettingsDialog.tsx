import { useRef, useState } from 'react';
import type { ProjectView } from '@droidex/protocol';
import { Button } from '../../components/ui/Button';
import { Dialog, DialogActions, DialogBody, DialogTitle } from '../../components/ui/Dialog';
import { Field, Input } from '../../components/ui/Field';
import { renameProject } from './projectCommands';

/* The Project's name. The lead's harness and model are the composer's to
   pick, and archiving and deleting live in the Project's menu. */
export function ProjectSettingsDialog({
  project,
  onClose,
}: {
  project: ProjectView;
  onClose: () => void;
}) {
  const [name, setName] = useState(project.name);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const nameRef = useRef<HTMLInputElement>(null);
  const renamed = name.trim() !== project.name;

  const save = async () => {
    setBusy(true);
    setError(undefined);
    try {
      await renameProject(project.id, name.trim());
      onClose();
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : String(saveError));
      setBusy(false);
    }
  };

  return (
    <Dialog
      size="form"
      onClose={onClose}
      dismissible={!busy}
      initialFocusRef={nameRef}
      aria-busy={busy}
    >
      <form
        className="flex min-h-0 flex-col"
        onSubmit={(event) => {
          event.preventDefault();
          if (!busy && name.trim() && renamed) void save();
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
          <Button variant="ghost" disabled={busy} onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="submit"
            variant="primary"
            loading={busy}
            disabled={busy || !name.trim() || !renamed}
          >
            Save
          </Button>
        </DialogActions>
      </form>
    </Dialog>
  );
}
