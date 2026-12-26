import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { HANDLE_INPUT_PATTERN } from '../../../packages/remote/src';
import type { RemoteProfile } from '../../../packages/remote/src/desktop';
import { Button } from '../../components/ui/Button';
import { Dialog, DialogActions, DialogBody, DialogTitle } from '../../components/ui/Dialog';
import { Field, Input } from '../../components/ui/Field';
import { Spinner } from '../../components/ui/Spinner';
import { isRemoteClient } from '../../lib/desktop';
import { ipcErrorMessage } from '../../lib/ipcError';
import { ProfileAvatar, profileSeed } from './ProfileAvatar';
import { openPhoto, profileToSave, type PickedPhoto } from './profilePhoto';

const loadCropper = () => import('./ProfilePhotoCropper');
const ProfilePhotoCropper = lazy(() =>
  loadCropper().then((module) => ({ default: module.ProfilePhotoCropper })),
);

export function ProfileEditDialog({
  profile,
  sharing,
  usernameLock,
  onSave,
  onSaved,
  onClose,
}: {
  profile: RemoteProfile;
  /** About to share: a public card needs a name and an address, so both are asked for. */
  sharing: boolean;
  /** Why the username cannot change now, or null when it can. */
  usernameLock: string | null;
  onSave: (profile: RemoteProfile) => Promise<unknown>;
  onSaved: () => void;
  onClose: () => void;
}) {
  const [draft, setDraft] = useState(profile);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [picked, setPicked] = useState<PickedPhoto | null>(null);
  const [opening, setOpening] = useState(false);
  const [photoError, setPhotoError] = useState('');
  const fileRef = useRef<HTMLInputElement>(null);
  const photoButtonRef = useRef<HTMLButtonElement>(null);
  const returning = useRef(false);

  useEffect(
    () => () => {
      if (picked) URL.revokeObjectURL(picked.url);
    },
    [picked],
  );
  useEffect(() => {
    if (picked || !returning.current) return;
    returning.current = false;
    photoButtonRef.current?.focus();
  }, [picked]);

  const closeCropper = () => {
    returning.current = true;
    setPicked(null);
  };

  const save = async () => {
    setSaving(true);
    setError('');
    try {
      await onSave(profileToSave(draft));
      onSaved();
    } catch (cause) {
      setError(ipcErrorMessage(cause));
      setSaving(false);
    }
  };

  const choose = async (file: File) => {
    setOpening(true);
    setPhotoError('');
    try {
      // The cropper loads while the picture decodes; if it fails, its lazy render reports it.
      loadCropper().catch(() => undefined);
      setPicked(await openPhoto(file));
    } catch (cause) {
      setPhotoError(ipcErrorMessage(cause));
    } finally {
      setOpening(false);
    }
  };

  if (picked) {
    return (
      <Dialog onClose={closeCropper}>
        <Suspense
          fallback={
            <DialogBody className="flex justify-center py-12">
              <Spinner className="size-icon-md animate-spin text-muted" aria-hidden="true" />
            </DialogBody>
          }
        >
          <ProfilePhotoCropper
            photo={picked}
            onBack={closeCropper}
            onDone={(photo) => {
              setDraft({ ...draft, photo });
              closeCropper();
            }}
          />
        </Suspense>
      </Dialog>
    );
  }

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
          <div className="flex flex-col items-center gap-2 pb-6 pt-2">
            <ProfileAvatar seed={profileSeed(draft)} photo={draft.photo} size={72} />
            <div className="flex gap-1">
              <Button
                ref={photoButtonRef}
                variant="ghost"
                size="sm"
                className="touch-target"
                loading={opening}
                onClick={() => fileRef.current?.click()}
              >
                {draft.photo ? 'Change photo' : 'Add photo'}
              </Button>
              {draft.photo && (
                <Button
                  variant="ghost"
                  size="sm"
                  className="touch-target"
                  onClick={() => {
                    setDraft({ displayName: draft.displayName, username: draft.username });
                  }}
                >
                  Remove
                </Button>
              )}
            </div>
            <input
              ref={fileRef}
              type="file"
              accept="image/*"
              aria-label="Choose a photo"
              hidden
              onChange={(event) => {
                const file = event.target.files?.[0];
                // The same file chosen again must still fire a change.
                event.target.value = '';
                if (file) void choose(file);
              }}
            />
            {photoError !== '' && (
              <p role="alert" className="text-center text-body text-danger">
                {photoError}
              </p>
            )}
          </div>
          <div className="flex flex-col gap-4">
            <Field label="Nickname" hint={nicknameHint(sharing, draft.photo !== undefined)}>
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

function nicknameHint(sharing: boolean, photo: boolean): string {
  if (sharing) {
    return photo
      ? 'Shown on the card. It does not have to be your real name. Your photo is not on the public page.'
      : 'Shown on the card. It does not have to be your real name.';
  }
  return isRemoteClient()
    ? 'Optional. Kept on your laptop and shown on the devices you pair.'
    : 'Optional. Stays on this computer unless you share your profile or pair a device.';
}
