import { useRef, useState } from 'react';
import { SecretInput } from '../../components/secrets/SecretInput';
import { useVaultAction } from '../../components/secrets/useVaultAction';
import { Button } from '../../components/ui/Button';
import { Dialog, DialogActions, DialogBody, DialogTitle } from '../../components/ui/Dialog';
import { Field, Input } from '../../components/ui/Field';
import type { SignInResult } from '../../lib/desktopContract';

/** Saves a website's login before any agent needs it. The password stays in its field. */
export function AddLoginDialog({
  onAdd,
  onClose,
}: {
  onAdd: (login: { site: string; username: string; password: string }) => Promise<SignInResult>;
  onClose: () => void;
}) {
  const siteRef = useRef<HTMLInputElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);
  const [site, setSite] = useState('');
  const [username, setUsername] = useState('');
  const [hasPassword, setHasPassword] = useState(false);
  const { busy, error, setError, run } = useVaultAction();
  const isBusy = busy !== null;
  const isReady = site.trim() !== '' && username.trim() !== '' && hasPassword;

  const save = async () => {
    if (!isReady) return;
    const password = passwordRef.current?.value ?? '';
    if (await run('save', () => onAdd({ site, username, password }))) onClose();
  };

  return (
    <Dialog onClose={onClose} dismissible={!isBusy} initialFocusRef={siteRef}>
      <DialogTitle>Add a login</DialogTitle>
      <DialogBody className="flex flex-col gap-4">
        <Field label="Website" hint="The address of its sign-in page.">
          <Input
            ref={siteRef}
            value={site}
            placeholder="github.com"
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="off"
            spellCheck={false}
            disabled={isBusy}
            onChange={(event) => {
              setSite(event.target.value);
              setError(null);
            }}
          />
        </Field>
        <Field label="Username or email">
          <Input
            value={username}
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="off"
            spellCheck={false}
            data-1p-ignore
            disabled={isBusy}
            onChange={(event) => {
              setUsername(event.target.value);
              setError(null);
            }}
          />
        </Field>
        <Field
          label="Password"
          error={error ?? undefined}
          hint="Encrypted with your Keychain. Agents ask before they use it."
        >
          <SecretInput
            ref={passwordRef}
            noun="password"
            disabled={isBusy}
            onInput={(event) => {
              setHasPassword(event.currentTarget.value !== '');
              setError(null);
            }}
            onEnter={() => void save()}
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
          Add
        </Button>
      </DialogActions>
    </Dialog>
  );
}
