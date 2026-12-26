import { useGoogleSignIn } from './googleSignIn';
import { SiteIcon } from './SiteIcon';
import { useVaultAction } from '../../components/secrets/useVaultAction';
import { Button } from '../../components/ui/Button';

/** Google's sites in the import: signed in to on the page, once, as they cannot be brought over. */
export function GoogleSignInRow({
  disabled,
  profileFor,
  onOpened,
}: {
  disabled: boolean;
  /** The profile to sign in on, or undefined when it could not be made. */
  profileFor: () => Promise<string | undefined>;
  onOpened: () => void;
}) {
  const signIn = useGoogleSignIn();
  const { busy, run } = useVaultAction();
  const start = () =>
    run('save', async () => {
      const profile = await profileFor();
      if (!profile || !signIn) return { ok: true };
      await signIn(profile);
      onOpened();
      return { ok: true };
    });
  return (
    <div className="flex items-center gap-3 rounded-md bg-elevated py-2 pl-3 pr-2">
      <SiteIcon site="google.com" />
      <div className="min-w-0 flex-1">
        <p className="text-body text-primary">Google, Gmail and YouTube</p>
        <p className="text-pretty text-caption text-muted">
          {signIn
            ? 'Google ends copied sign-ins, so sign in once here. Agents can then read your email.'
            : 'Google ends copied sign-ins. Open a chat to sign in there once.'}
        </p>
      </div>
      <Button
        variant="raised"
        size="sm"
        loading={busy !== null}
        disabled={disabled || !signIn}
        onClick={() => void start()}
      >
        Sign in here
      </Button>
    </div>
  );
}
