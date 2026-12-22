import { useId, useRef, useState } from 'react';
import { X } from '@droidex/icons';
import { shallowEqual, useStoreDispatch, useStoreSelector } from '../../hooks/useStore';
import { pickDirectory } from '../../lib/desktop';
import { resolveNewChatCwd } from '../../lib/workspaces';
import { Button } from '../../components/ui/Button';
import { Dialog, DialogActions, DialogBody, DialogTitle } from '../../components/ui/Dialog';
import { Field, Input } from '../../components/ui/Field';
import { createProject, type ProjectLeadChoice } from './projectCommands';
import { LeadPicker } from './LeadPicker';

export function NewProjectDialog({ onClose }: { onClose: () => void }) {
  const dispatch = useStoreDispatch();
  const defaults = useStoreSelector(
    (state) => ({
      cwd:
        resolveNewChatCwd(
          state.activeAppSessionId ? state.sessions[state.activeAppSessionId] : null,
          state.draftChat,
        ) ||
        (state.workspaceCwds.at(0) ?? ''),
      provider: state.draftProvider,
    }),
    shallowEqual,
  );
  const [name, setName] = useState('');
  const [cwd, setCwd] = useState(defaults.cwd);
  const [goal, setGoal] = useState('');
  const [lead, setLead] = useState<ProjectLeadChoice>({ provider: defaults.provider });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const nameRef = useRef<HTMLInputElement>(null);
  const goalId = useId();
  const descriptionId = useId();
  const ready = name.trim() !== '' && cwd.trim() !== '' && goal.trim() !== '';

  const submit = async () => {
    if (!ready || busy) return;
    setBusy(true);
    setError(undefined);
    try {
      const project = await createProject({ name: name.trim(), goal, cwd: cwd.trim(), lead });
      dispatch({ type: 'OPEN_PROJECT', projectId: project.id });
      onClose();
    } catch (createError) {
      setError(createError instanceof Error ? createError.message : String(createError));
      setBusy(false);
    }
  };

  const chooseFolder = async () => {
    const picked = await pickDirectory();
    if (picked) setCwd(picked);
  };

  return (
    <Dialog
      size="form"
      onClose={onClose}
      dismissible={!busy}
      initialFocusRef={nameRef}
      aria-describedby={descriptionId}
      aria-busy={busy}
    >
      <form
        className="flex min-h-0 flex-col"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <div className="flex items-start justify-between gap-4">
          <div>
            <DialogTitle>New project</DialogTitle>
            <p id={descriptionId} className="mt-1 text-body text-secondary">
              A lead plans the goal, starts workers on its tasks and asks you when it needs you.
            </p>
          </div>
          <Button
            variant="ghost"
            size="sm"
            icon={X}
            onClick={onClose}
            disabled={busy}
            aria-label="Close new project"
            className="-mr-2 -mt-1"
          />
        </div>

        <DialogBody className="flex flex-col gap-4">
          <Field label="Name">
            <Input
              ref={nameRef}
              value={name}
              placeholder="Release 2.4"
              maxLength={200}
              onChange={(event) => {
                setName(event.target.value);
              }}
            />
          </Field>

          <Field
            label="Workspace folder"
            hint="In a Git repository, DROIDEX gives this Project its own integration branch and worktree."
          >
            <Input
              value={cwd}
              placeholder="/path/to/repository"
              spellCheck={false}
              autoCorrect="off"
              autoCapitalize="off"
              onChange={(event) => {
                setCwd(event.target.value);
              }}
              actions={
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    void chooseFolder();
                  }}
                >
                  Choose…
                </Button>
              }
            />
          </Field>

          <div className="flex flex-col gap-1.5">
            <label htmlFor={goalId} className="select-none text-label text-secondary">
              Goal
            </label>
            <textarea
              id={goalId}
              value={goal}
              rows={4}
              placeholder="What should be true when this project is done?"
              onChange={(event) => {
                setGoal(event.target.value);
              }}
              className="w-full resize-none rounded-md bg-field px-3 py-2 text-body-lg text-primary transition-colors duration-150 ease-out placeholder:text-muted hover:bg-active"
            />
          </div>

          <div className="flex flex-col items-start gap-1.5">
            <span className="select-none text-label text-secondary">Lead</span>
            {/* A quiet chip aligns its text, not its fill, with the fields above. */}
            <div className="-ml-2.5 flex min-w-0 max-w-full">
              <LeadPicker lead={lead} onChange={setLead} placement="bottom-start" />
            </div>
          </div>

          {error && (
            <p role="alert" className="text-body text-danger">
              {error}
            </p>
          )}
        </DialogBody>

        <DialogActions>
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" loading={busy} disabled={!ready || busy}>
            Create project
          </Button>
        </DialogActions>
      </form>
    </Dialog>
  );
}
