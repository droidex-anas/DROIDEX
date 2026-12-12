import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { ExternalLink, Eye, EyeOff, KeyRound, Lock } from '@droidex/icons';
import type { SecretRequest } from '@droidex/protocol';
import { openExternal } from '../../lib/onboarding';
import {
  SECRET_MIN_LENGTH,
  SECRET_SERVICE_NOUN,
  SECRET_SERVICE_TOKEN_PAGE,
  secretVault,
} from '../../lib/secrets';
import { Button } from '../ui/Button';
import { Input } from '../ui/Field';
import { useVaultAction } from './useVaultAction';

// The shortest value the vault accepts: shorter ones would make the output
// scrubber blank out ordinary words.

/**
 * The paste card for a secret an agent asked for. The value lives only in the
 * input element: it never enters React state or the store, goes straight to
 * the desktop app, and the field is emptied as soon as it has gone.
 */
export function SecretRequestCard({
  request,
  agent,
  onSettled,
}: {
  request: Omit<SecretRequest, 'appSessionId'>;
  agent: string;
  /** Called once the vault has applied a save, a pick or a decline, with which one. */
  onSettled?: (action: string) => void;
}) {
  const vault = secretVault();
  const inputRef = useRef<HTMLInputElement>(null);
  const [length, setLength] = useState(0);
  const [revealed, setRevealed] = useState(false);
  const action = useVaultAction<string>();
  const { busy, error, setError } = action;
  const settle = async (...args: Parameters<typeof action.run>) => {
    if (await action.run(...args)) onSettled?.(args[0]);
  };

  useEffect(() => {
    const input = inputRef.current;
    return () => {
      if (input) input.value = '';
    };
  }, []);

  const save = () =>
    settle('save', () => {
      const input = inputRef.current;
      const value = input?.value.trim() ?? '';
      if (value.length < SECRET_MIN_LENGTH) return undefined;
      // Cleared once the vault takes it, so a refused paste can be fixed and sent again.
      return vault?.submit({ requestId: request.requestId, value }).then((result) => {
        if (result.ok && input) input.value = '';
        if (result.ok) setLength(0);
        return result;
      });
    });

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
    event.preventDefault();
    void save();
  };

  const offered = request.saved.slice(0, 3);
  const noun = SECRET_SERVICE_NOUN[request.service];
  const tokenPage = SECRET_SERVICE_TOKEN_PAGE[request.service];

  return (
    <div className="px-4 pt-3.5 pb-3.5">
      <div className="flex items-start gap-2.5">
        <KeyRound className="mt-px size-icon-md shrink-0 text-secondary" aria-hidden />
        <div className="min-w-0 flex-1">
          <div className="text-body-strong text-primary">
            {agent} needs {noun}
          </div>
          <div className="mt-0.5 text-caption break-words text-muted">
            Saved as <span className="font-medium text-secondary">{request.label}</span> ·{' '}
            {request.name}
          </div>
        </div>
      </div>

      {request.reason && (
        <p className="mt-3 text-body text-pretty break-words text-secondary">“{request.reason}”</p>
      )}

      {vault ? (
        <>
          <div className="mt-3">
            <Input
              ref={inputRef}
              type={revealed ? 'text' : 'password'}
              aria-label={`Paste ${noun}`}
              placeholder={`Paste ${noun}`}
              autoComplete="off"
              autoCorrect="off"
              autoCapitalize="off"
              spellCheck={false}
              data-dd-privacy="hidden"
              data-1p-ignore
              autoFocus
              invalid={error !== null}
              disabled={busy !== null}
              onInput={(event) => {
                setLength(event.currentTarget.value.trim().length);
                setError(null);
              }}
              onKeyDown={onKeyDown}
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
            <p
              className={
                error
                  ? 'mt-1.5 text-caption text-danger'
                  : 'mt-1.5 flex items-center gap-1.5 text-caption text-muted'
              }
              role={error ? 'alert' : undefined}
            >
              {error ?? (
                <>
                  <Lock className="size-3 shrink-0" aria-hidden />
                  Kept in your Keychain. The agent can use it but never sees it.
                </>
              )}
            </p>
          </div>

          {offered.length > 0 && (
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <span className="text-caption text-muted">Or use a saved one</span>
              {offered.map((secret) => (
                <Button
                  key={secret.id}
                  variant="secondary"
                  size="sm"
                  icon={KeyRound}
                  loading={busy === secret.id}
                  busy={busy !== null}
                  onClick={() =>
                    void settle(secret.id, () =>
                      vault.useSaved({ requestId: request.requestId, secretId: secret.id }),
                    )
                  }
                >
                  {secret.label}
                </Button>
              ))}
            </div>
          )}

          <div className="mt-4 flex items-center justify-end gap-2">
            {tokenPage && (
              <Button
                variant="ghost"
                icon={ExternalLink}
                className="mr-auto"
                onClick={() => void openExternal(tokenPage)}
              >
                Get {noun.replace(/^an? /, '')}
              </Button>
            )}
            <Button
              variant="ghost"
              loading={busy === 'decline'}
              busy={busy !== null}
              onClick={() =>
                void settle('decline', () => vault.decline({ requestId: request.requestId }))
              }
            >
              Decline
            </Button>
            <Button
              variant="primary"
              loading={busy === 'save'}
              busy={busy !== null}
              disabled={length < SECRET_MIN_LENGTH}
              onClick={() => void save()}
            >
              Save
            </Button>
          </div>
        </>
      ) : (
        <p className="mt-3 flex items-center gap-1.5 text-caption text-muted">
          <Lock className="size-3 shrink-0" aria-hidden />
          Open DROIDEX on your Mac to paste this. Secrets are only typed where they are stored.
        </p>
      )}
    </div>
  );
}
