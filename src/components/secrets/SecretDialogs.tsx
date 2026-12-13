import { useEffect, useRef, useState } from 'react';
import { Eye, EyeOff } from '@droidex/icons';
import type { SecretSummary } from '@droidex/protocol';
import { Button } from '../ui/Button';
import { Dialog, DialogActions, DialogBody, DialogTitle } from '../ui/Dialog';
import { Field, Input } from '../ui/Field';
import type { SecretResult } from '../../lib/desktopContract';
import { SECRET_MIN_LENGTH } from '../../lib/secrets';
import { useVaultAction } from './useVaultAction';

// Every dialog here stays open on a refusal and says why, and closes once the
// vault has applied the change.
function useDialogAction(onDone: () => void) {
  const action = useVaultAction();
  const run = async (call: () => Promise<SecretResult> | undefined) => {
    if (await action.run('save', call)) onDone();
  };
  return { ...action, busy: action.busy !== null, run };
}

/** A new value for a saved secret. Like the paste card, the value never enters React state. */
export function ReplaceSecretDialog({
  secret,
  onReplace,
  onClose,
}: {
  secret: SecretSummary;
  onReplace: (value: string) => Promise<SecretResult> | undefined;
  onClose: () => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [length, setLength] = useState(0);
  const [revealed, setRevealed] = useState(false);
  const { busy, error, setError, run } = useDialogAction(onClose);

  useEffect(() => {
    const input = inputRef.current;
    return () => {
      if (input) input.value = '';
    };
  }, []);

  const save = () =>
    run(() => {
      const input = inputRef.current;
      const value = input?.value.trim() ?? '';
      if (value.length < SECRET_MIN_LENGTH) return undefined;
      // Cleared once the vault takes it, so a refused paste can be fixed and sent again.
      return onReplace(value)?.then((result) => {
        if (result.ok && input) input.value = '';
        if (result.ok) setLength(0);
        return result;
      });
    });

  return (
    <Dialog onClose={onClose} dismissible={!busy} initialFocusRef={inputRef}>
      <DialogTitle>Replace {secret.label}</DialogTitle>
      <DialogBody>
        <p className="mb-4 text-body-lg text-secondary">
          Every agent that uses {secret.name} gets the new value from its next run.
        </p>
        <Field
          label="New value"
          error={error ?? undefined}
          hint="Kept in your Keychain. Agents can use it but never see it."
        >
          <Input
            ref={inputRef}
            type={revealed ? 'text' : 'password'}
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="off"
            spellCheck={false}
            data-dd-privacy="hidden"
            data-1p-ignore
            disabled={busy}
            onInput={(event) => {
              setLength(event.currentTarget.value.trim().length);
              setError(null);
            }}
            onKeyDown={(event) => {
              if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
              event.preventDefault();
              void save();
            }}
            actions={
              <Button
                variant="ghost"
                size="sm"
                icon={revealed ? EyeOff : Eye}
                aria-label="Show value"
                aria-pressed={revealed}
                onClick={() => {
                  setRevealed((current) => !current);
                  inputRef.current?.focus();
                }}
              />
            }
          />
        </Field>
      </DialogBody>
      <DialogActions>
        <Button variant="ghost" onClick={onClose} disabled={busy}>
          Cancel
        </Button>
        <Button
          variant="primary"
          loading={busy}
          busy={busy}
          disabled={length < SECRET_MIN_LENGTH}
          onClick={() => void save()}
        >
          Replace
        </Button>
      </DialogActions>
    </Dialog>
  );
}

export function RenameSecretDialog({
  secret,
  onRename,
  onClose,
}: {
  secret: SecretSummary;
  onRename: (label: string) => Promise<SecretResult> | undefined;
  onClose: () => void;
}) {
  const [label, setLabel] = useState(secret.label);
  const { busy, error, setError, run } = useDialogAction(onClose);
  const trimmed = label.trim();
  const save = () =>
    run(() => (trimmed && trimmed !== secret.label ? onRename(trimmed) : undefined));

  return (
    <Dialog onClose={onClose} dismissible={!busy}>
      <DialogTitle>Rename secret</DialogTitle>
      <DialogBody>
        <Field label="Name" error={error ?? undefined} hint={`Agents still use ${secret.name}.`}>
          <Input
            value={label}
            maxLength={80}
            autoFocus
            disabled={busy}
            onChange={(event) => {
              setLabel(event.target.value);
              setError(null);
            }}
            onKeyDown={(event) => {
              if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
              event.preventDefault();
              void save();
            }}
          />
        </Field>
      </DialogBody>
      <DialogActions>
        <Button variant="ghost" onClick={onClose} disabled={busy}>
          Cancel
        </Button>
        <Button
          variant="primary"
          loading={busy}
          busy={busy}
          disabled={!trimmed || trimmed === secret.label}
          onClick={() => void save()}
        >
          Rename
        </Button>
      </DialogActions>
    </Dialog>
  );
}

export function DeleteSecretDialog({
  secret,
  onDelete,
  onClose,
}: {
  secret: SecretSummary;
  onDelete: () => Promise<SecretResult> | undefined;
  onClose: () => void;
}) {
  const { busy, error, run } = useDialogAction(onClose);
  return (
    <Dialog role="alertdialog" onClose={onClose} dismissible={!busy}>
      <DialogTitle>Delete {secret.label}?</DialogTitle>
      <DialogBody>
        <p className="text-body-lg text-secondary">
          It is removed from your Keychain. Agents that use {secret.name} will have to ask you for
          it again. This can’t be undone.
        </p>
        {error && (
          <p className="mt-3 text-caption text-danger" role="alert">
            {error}
          </p>
        )}
      </DialogBody>
      <DialogActions>
        <Button variant="ghost" onClick={onClose} disabled={busy}>
          Cancel
        </Button>
        <Button variant="danger" loading={busy} busy={busy} onClick={() => void run(onDelete)}>
          Delete
        </Button>
      </DialogActions>
    </Dialog>
  );
}
