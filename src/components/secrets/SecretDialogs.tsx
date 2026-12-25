import { useRef, useState } from 'react';
import { SECRET_SERVICES, type SecretService, type SecretSummary } from '@droidex/protocol';
import { Button } from '../ui/Button';
import { Dialog, DialogActions, DialogBody, DialogTitle } from '../ui/Dialog';
import { Field, Input } from '../ui/Field';
import type { SecretResult } from '../../lib/desktopContract';
import { SECRET_MIN_LENGTH } from '../../lib/secrets';
import { SecretInput } from './SecretInput';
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

/** The name agents use for a key called this: "OpenRouter key" is OPENROUTER_KEY. */
function nameFor(label: string): string {
  return label
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '_')
    .replace(/^[^A-Z]+|_+$/g, '')
    .slice(0, 64);
}

function serviceFor(name: string): SecretService {
  return SECRET_SERVICES.find((service) => name.includes(service.toUpperCase())) ?? 'other';
}

/** Saves a key before any agent asks for it. */
export function AddSecretDialog({
  onAdd,
  onClose,
}: {
  onAdd: (
    secret: Pick<SecretSummary, 'name' | 'label' | 'service'> & { value: string },
  ) => Promise<SecretResult> | undefined;
  onClose: () => void;
}) {
  const labelRef = useRef<HTMLInputElement>(null);
  const valueRef = useRef<HTMLInputElement>(null);
  const [label, setLabel] = useState('');
  const [typedName, setTypedName] = useState<string | null>(null);
  const [length, setLength] = useState(0);
  const { busy, error, setError, run } = useDialogAction(onClose);
  const name = typedName ?? nameFor(label);
  const isReady = label.trim() !== '' && name.length > 1 && length >= SECRET_MIN_LENGTH;

  const save = () =>
    run(() =>
      isReady
        ? onAdd({
            name,
            label: label.trim(),
            service: serviceFor(name),
            value: valueRef.current?.value.trim() ?? '',
          })
        : undefined,
    );

  return (
    <Dialog onClose={onClose} dismissible={!busy} initialFocusRef={labelRef}>
      <DialogTitle>Add a key</DialogTitle>
      <DialogBody className="flex flex-col gap-4">
        <Field label="What it is for">
          <Input
            ref={labelRef}
            value={label}
            maxLength={80}
            placeholder="OpenRouter key"
            disabled={busy}
            onChange={(event) => {
              setLabel(event.target.value);
              setError(null);
            }}
          />
        </Field>
        <Field label="Name agents use" hint="Capital letters, digits and underscores.">
          <Input
            value={name}
            maxLength={64}
            placeholder="OPENROUTER_KEY"
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="off"
            spellCheck={false}
            disabled={busy}
            onChange={(event) => {
              setTypedName(event.target.value.toUpperCase().replace(/[^A-Z0-9_]/g, '_'));
              setError(null);
            }}
          />
        </Field>
        <Field
          label="Value"
          error={error ?? undefined}
          hint="Encrypted with your Keychain. An agent asks you each time it uses it."
        >
          <SecretInput
            ref={valueRef}
            disabled={busy}
            onInput={(event) => {
              setLength(event.currentTarget.value.trim().length);
              setError(null);
            }}
            onEnter={() => void save()}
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
          disabled={!isReady}
          onClick={() => void save()}
        >
          Add
        </Button>
      </DialogActions>
    </Dialog>
  );
}

/** A new value for a saved secret. */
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
  const { busy, error, setError, run } = useDialogAction(onClose);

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
        <p className="mb-4 text-body text-secondary">
          Every agent that uses {secret.name} gets the new value from its next run.
        </p>
        <Field
          label="New value"
          error={error ?? undefined}
          hint="Kept in your Keychain. Agents can use it but never see it."
        >
          <SecretInput
            ref={inputRef}
            disabled={busy}
            onInput={(event) => {
              setLength(event.currentTarget.value.trim().length);
              setError(null);
            }}
            onEnter={() => void save()}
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
      <DialogTitle>Rename key</DialogTitle>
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
        <p className="text-body text-secondary">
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
