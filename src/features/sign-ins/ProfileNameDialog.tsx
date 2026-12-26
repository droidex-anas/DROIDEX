import { useRef, useState } from 'react';
import { useVaultAction } from '../../components/secrets/useVaultAction';
import { Button } from '../../components/ui/Button';
import { Dialog, DialogActions, DialogBody, DialogTitle } from '../../components/ui/Dialog';
import { Field, Input } from '../../components/ui/Field';
import type { SignInResult } from '../../lib/desktopContract';

/** Names a new browser profile, or gives one there is another name. */
export function ProfileNameDialog({
  current,
  onSave,
  onClose,
}: {
  /** The name it has, when there is a profile to rename. */
  current?: string;
  onSave: (name: string) => Promise<SignInResult<unknown> | undefined>;
  onClose: () => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [name, setName] = useState(current ?? '');
  const { busy, error, setError, run } = useVaultAction();
  const isBusy = busy !== null;
  const isReady = name.trim() !== '' && name.trim() !== current;

  const save = async () => {
    if (isReady && (await run('save', () => onSave(name.trim())))) onClose();
  };

  return (
    <Dialog onClose={onClose} dismissible={!isBusy} initialFocusRef={inputRef}>
      <DialogTitle>{current ? `Rename ${current}` : 'New browser profile'}</DialogTitle>
      <DialogBody>
        <Field
          label="Name"
          error={error ?? undefined}
          hint={current ? undefined : 'It starts signed out of everything, apart from your others.'}
        >
          <Input
            ref={inputRef}
            value={name}
            maxLength={40}
            placeholder="Work"
            disabled={isBusy}
            onChange={(event) => {
              setName(event.target.value);
              setError(null);
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.nativeEvent.isComposing) void save();
            }}
          />
        </Field>
      </DialogBody>
      <DialogActions>
        <Button variant="ghost" onClick={onClose} disabled={isBusy}>
          Cancel
        </Button>
        <Button
          variant="primary"
          loading={isBusy}
          busy={isBusy}
          disabled={!isReady}
          onClick={() => void save()}
        >
          {current ? 'Rename' : 'Create profile'}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
