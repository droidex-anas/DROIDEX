import { useState } from 'react';
import { HANDLE_INPUT_PATTERN } from '../../../packages/remote/src';
import { Button } from '../../components/ui/Button';
import { Dialog, DialogActions, DialogBody, DialogTitle } from '../../components/ui/Dialog';
import { Field, Input } from '../../components/ui/Field';
import { ipcErrorMessage } from '../../lib/ipcError';
import { ProfileAvatar, profileSeed } from './ProfileAvatar';
import type { ProfileIdentity } from './profileShare';

export function ProfileEditDialog({
  profile,
  sharing,
  usernameLock,
  onSave,
  onSaved,
  onClose,
}: {
  profile: ProfileIdentity;
  /** About to share: a public card needs a name and an address, so both are asked for. */
  sharing: boolean;
  /** Why the username cannot change now, or null when it can. */
  usernameLock: string | null;
  onSave: (profile: ProfileIdentity) => Promise<unknown>;
  onSaved: () => void;
  onClose: () => void;
}) {
  const [draft, setDraft] = useState(profile);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const save = async () => {
    setSaving(true);
    setError('');
    try {
      await onSave({
        displayName: draft.displayName.trim(),
        username: draft.username.trim().toLowerCase(),
      });
      onSaved();
    } catch (cause) {
      setError(ipcErrorMessage(cause));
      setSaving(false);
    }
  };

  return (
    <Dialog onClose={onClose}>
      <form
        className="flex min-h-0 flex-col"
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <DialogTitle>{sharing ? 'Choose how you appear' : 'Edit profile'}</DialogTitle>
        <DialogBody>
          <div className="flex justify-center pb-6 pt-2">
            <ProfileAvatar seed={profileSeed(draft)} size={72} />
          </div>
          <div className="flex flex-col gap-4">
            <Field
              label="Nickname"
              hint={
                sharing
                  ? 'Shown on the card. It does not have to be your real name.'
                  : 'Optional. Stays on this computer unless you share your profile or pair a device.'
              }
            >
              <Input
                autoFocus
                required={sharing}
                maxLength={80}
                placeholder="Ada"
                value={draft.displayName}
                onChange={(event) => {
                  setDraft({ ...draft, displayName: event.target.value });
                }}
              />
            </Field>
            {(sharing || profile.username !== '') && (
              <Field
                label="Username"
                hint={
                  usernameLock ??
                  'The address of your public page and of Remote. 3 to 30 lowercase letters, numbers or hyphens.'
                }
              >
                <Input
                  leading="@"
                  required
                  pattern={HANDLE_INPUT_PATTERN}
                  disabled={usernameLock !== null}
                  minLength={3}
                  maxLength={30}
                  placeholder="ada"
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                  value={draft.username}
                  onChange={(event) => {
                    setDraft({ ...draft, username: event.target.value.toLowerCase() });
                  }}
                />
              </Field>
            )}
          </div>
          {error !== '' && (
            <p role="alert" className="mt-4 text-body text-danger">
              {error}
            </p>
          )}
        </DialogBody>
        <DialogActions>
          <Button variant="ghost" disabled={saving} onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" loading={saving}>
            {sharing ? 'Continue' : 'Save'}
          </Button>
        </DialogActions>
      </form>
    </Dialog>
  );
}
