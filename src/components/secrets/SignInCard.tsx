import { useRef, useState } from 'react';
import { AnimatePresence } from 'framer-motion';
import type { SignInRequest } from '@droidex/protocol';
import { ImportSignInsDialog } from '../../features/sign-ins/ImportSignInsDialog';
import { useStoreDispatch, useStoreSelector } from '../../hooks/useStore';
import { profileOfPage, useBrowserProfiles } from '../../lib/browserProfiles';
import { secretVault } from '../../lib/secrets';
import { browserToImportFrom, isGoogleSite, isOnSite, useSignInBrowsers } from '../../lib/signIns';
import { Approval } from '../Approval';
import { Switch } from '../Switch';
import { Button } from '../ui/Button';
import { ChoiceRow } from '../ui/Choice';
import { Input } from '../ui/Field';
import { AnswerOnMac } from './SecretApprovalAnswers';
import { SecretInput } from './SecretInput';
import { useVaultAction } from './useVaultAction';

/** How the user is signing in: with a login typed here, or on the page itself. */
type Way = 'choose' | 'type' | 'page';

/**
 * An agent stopped at a site's sign-in form. The user gives it a login for this
 * site, brings the sign-in they already have in another browser, or signs in on
 * the page. A typed login goes straight to the desktop app, never to the agent.
 */
export function SignInCard({ signIn, agent }: { signIn: SignInRequest; agent: string }) {
  const { appSessionId, requestId, origin, saved } = signIn;
  const vault = secretVault();
  const dispatch = useStoreDispatch();
  const browsers = useSignInBrowsers();
  const profiles = useBrowserProfiles();
  const browserSessionId = useStoreSelector((state) =>
    appSessionId in state.browsers ? state.browsers[appSessionId].browserSessionId : undefined,
  );
  const [way, setWay] = useState<Way>(saved ? 'choose' : 'type');
  const [isImportOpen, setIsImportOpen] = useState(false);
  const { busy, error, setError, run } = useVaultAction<string>();
  // Answered: the card waits for the sidecar to retire it, with nothing left to press.
  const [isAnswered, setIsAnswered] = useState(false);
  const isLocked = busy !== null || isAnswered;
  const { host, hostname, protocol } = new URL(origin);
  const isLocal = hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]';

  const answer = async (action: string, call: Parameters<typeof run>[1]) => {
    if (isAnswered) return;
    if (await run(action, call)) setIsAnswered(true);
  };

  return (
    <Approval
      asks={`${agent} needs to sign in to`}
      secret={host}
      why={
        way === 'page'
          ? 'Sign in on the page, then come back here. The agent waits.'
          : `DROIDEX fills it in for you. ${agent} doesn’t see the password.`
      }
    >
      {!vault ? (
        <AnswerOnMac />
      ) : (
        <>
          {protocol === 'http:' && !isLocal && way !== 'page' && (
            <p className="text-pretty text-body text-warning">
              This page is not encrypted, so others on the network could read the password.
            </p>
          )}

          {way === 'type' && (
            <LoginForm
              busy={isLocked}
              sending={busy === 'type'}
              isReplacing={saved}
              onEdit={() => {
                setError(null);
              }}
              onSubmit={(login) => void answer('type', () => vault.signIn({ requestId, ...login }))}
            />
          )}

          {error && (
            <p className="text-caption text-danger" role="alert">
              {error}
            </p>
          )}

          <div className="-mx-2 flex flex-col">
            {way === 'page' && (
              <ChoiceRow
                label="I’ve signed in"
                description={`${agent} goes on from the page.`}
                sending={busy === 'page'}
                aria-disabled={isLocked}
                onClick={() =>
                  void answer('page', () => vault.signedIn({ requestId, reload: false }))
                }
              />
            )}
            {way === 'choose' && (
              <>
                <ChoiceRow
                  label="Use my saved login"
                  description="Only this time."
                  sending={busy === 'once'}
                  aria-disabled={isLocked}
                  onClick={() =>
                    void answer('once', () => vault.useSavedLogin({ requestId, always: false }))
                  }
                />
                <ChoiceRow
                  label="Always use it on this site"
                  description="Any agent can sign in here without asking you."
                  lasting
                  sending={busy === 'always'}
                  aria-disabled={isLocked}
                  onClick={() =>
                    void answer('always', () => vault.useSavedLogin({ requestId, always: true }))
                  }
                />
                <ChoiceRow
                  label="Sign in another way"
                  description="With another login, or without a password."
                  aria-disabled={isLocked}
                  onClick={() => {
                    if (!isLocked) setWay('type');
                  }}
                />
              </>
            )}
            {way === 'type' && !isGoogleSite(hostname) && Boolean(browsers?.length) && (
              <ChoiceRow
                label={`Import my sign-in from ${browserToImportFrom(browsers ?? [])}`}
                description="No password needed."
                aria-disabled={isLocked}
                onClick={() => {
                  if (!isLocked) setIsImportOpen(true);
                }}
              />
            )}
            {way === 'type' && (
              <ChoiceRow
                label="Sign in on the page myself"
                description="Opens the page beside the chat."
                aria-disabled={isLocked}
                onClick={() => {
                  if (isLocked) return;
                  dispatch({ type: 'OPEN_UTILITY_TOOL', tool: 'browser', appSessionId });
                  setWay('page');
                }}
              />
            )}
            {way !== (saved ? 'choose' : 'type') && (
              <ChoiceRow
                label="Back"
                aria-disabled={isLocked}
                onClick={() => {
                  if (isLocked) return;
                  setError(null);
                  setWay(saved ? 'choose' : 'type');
                }}
              />
            )}
            <ChoiceRow
              label="Not now"
              description={`${agent} goes on without signing in.`}
              sending={busy === 'decline'}
              aria-disabled={isLocked}
              onClick={() => void answer('decline', () => vault.decline({ requestId }))}
            />
          </div>
        </>
      )}

      <AnimatePresence>
        {isImportOpen && (
          <ImportSignInsDialog
            site={hostname}
            into={profiles ? profileOfPage(profiles, browserSessionId) : undefined}
            onClose={() => {
              setIsImportOpen(false);
            }}
            onImported={({ sites }) => {
              if (sites.some((site) => isOnSite(hostname, site)))
                void answer('import', () => vault?.signedIn({ requestId, reload: true }));
            }}
          />
        )}
      </AnimatePresence>
    </Approval>
  );
}

/** A login typed here. It stays in the fields, never in React state or the store. */
function LoginForm({
  busy,
  sending,
  isReplacing,
  onEdit,
  onSubmit,
}: {
  busy: boolean;
  sending: boolean;
  /** The site has a saved login, and the user asked to type another. */
  isReplacing: boolean;
  onEdit: () => void;
  onSubmit: (login: { username: string; password: string; save: boolean }) => void;
}) {
  const usernameRef = useRef<HTMLInputElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);
  const [isComplete, setIsComplete] = useState(false);
  const [save, setSave] = useState(!isReplacing);

  const saveLabel = isReplacing ? 'Replace my saved login' : 'Save for next time';

  const read = () => ({
    username: usernameRef.current?.value.trim() ?? '',
    password: passwordRef.current?.value ?? '',
  });
  const review = () => {
    const { username, password } = read();
    setIsComplete(username !== '' && password !== '');
    onEdit();
  };
  const submit = () => {
    if (isComplete && !busy) onSubmit({ ...read(), save });
  };

  return (
    <div className="flex flex-col gap-2">
      <Input
        ref={usernameRef}
        variant="compact"
        aria-label="Username or email"
        placeholder="Username or email"
        autoComplete="off"
        autoCorrect="off"
        autoCapitalize="off"
        spellCheck={false}
        data-1p-ignore
        // Asked for with a click. A card that just arrived never takes focus.
        autoFocus={isReplacing}
        disabled={busy}
        onInput={review}
        onKeyDown={(event) => {
          if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
          event.preventDefault();
          passwordRef.current?.focus();
        }}
      />
      <SecretInput
        ref={passwordRef}
        noun="password"
        variant="compact"
        aria-label="Password"
        placeholder="Password"
        disabled={busy}
        onInput={review}
        onEnter={submit}
      />
      <div className="flex items-center gap-3 pt-1">
        <Switch label={saveLabel} checked={save} onChange={setSave} disabled={busy} />
        <span className="min-w-0 flex-1 text-body text-secondary">{saveLabel}</span>
        <Button
          variant="primary"
          loading={sending}
          busy={busy}
          disabled={!isComplete}
          onClick={submit}
        >
          Sign in
        </Button>
      </div>
    </div>
  );
}
