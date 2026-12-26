import { useRef, useState } from 'react';
import type { SecretRequest } from '@droidex/protocol';
import { openExternal } from '../../lib/onboarding';
import { SECRET_MIN_LENGTH, SECRET_SERVICE_NOUN, secretVault } from '../../lib/secrets';
import { SECRET_SERVICE_NAME, SECRET_SERVICE_TOKEN_PAGE } from './secretDetails';
import { Approval, ApprovalAnswers } from '../Approval';
import { Button } from '../ui/Button';
import { ChoiceRow } from '../ui/Choice';
import { SecretInput } from './SecretInput';
import { useVaultAction } from './useVaultAction';

/**
 * The paste card for a secret an agent asked for. The value goes straight from
 * the field to the desktop app, and the field is emptied once the vault has it.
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
  const action = useVaultAction<string>();
  const { busy, error, setError } = action;
  const settle = async (...args: Parameters<typeof action.run>) => {
    if (await action.run(...args)) onSettled?.(args[0]);
  };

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

  const savePasted = () => settle('save', () => vault?.submit({ requestId: request.requestId }));

  const { pastedEnding } = request;
  const offered = request.saved.slice(0, 3);
  const noun = SECRET_SERVICE_NOUN[request.service];
  const tokenPage = SECRET_SERVICE_TOKEN_PAGE[request.service];

  return (
    <Approval
      asks={pastedEnding === undefined ? `${agent} needs` : `${agent} wants to save`}
      secret={pastedEnding === undefined ? noun : `${noun} ending in ${pastedEnding}`}
      why={request.reason && `“${request.reason}”`}
    >
      {vault && pastedEnding !== undefined ? (
        <>
          <p className="break-words text-pretty text-body text-muted">
            {agent} says you pasted it, so check that it ends like yours. It is kept in your
            Keychain as {request.label} ({request.name}), and agents can then use it without seeing
            it. This chat keeps the message you pasted it in.
          </p>
          {error && (
            <p role="alert" className="text-body text-danger">
              {error}
            </p>
          )}
          <ApprovalAnswers
            busy={busy !== null}
            answers={[
              {
                label: 'Save',
                means: 'You don’t need to paste it again.',
                onPick: () => void savePasted(),
              },
              {
                label: 'Deny',
                means: 'It isn’t saved.',
                onPick: () =>
                  void settle('decline', () => vault.decline({ requestId: request.requestId })),
              },
            ]}
          />
        </>
      ) : vault ? (
        <>
          <div className="flex flex-col gap-2">
            <div className="flex items-center gap-2">
              <SecretInput
                ref={inputRef}
                variant="compact"
                className="min-w-0 flex-1"
                aria-label={`Paste ${noun}`}
                placeholder={`Paste ${noun}`}
                autoFocus
                invalid={error !== null}
                disabled={busy !== null}
                onInput={(event) => {
                  setLength(event.currentTarget.value.trim().length);
                  setError(null);
                }}
                onEnter={() => void save()}
              />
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
            {error && (
              <p role="alert" className="text-caption text-danger">
                {error}
              </p>
            )}
            <p className="break-words text-pretty text-caption text-muted">
              Kept in your Keychain as {request.label} ({request.name}). The agent can use it but
              never sees it.
            </p>
          </div>

          <div className="-mx-2 flex flex-col">
            {offered.map((secret) => (
              <ChoiceRow
                key={secret.id}
                label={`Use ${secret.label}`}
                description="Already in your Keychain."
                sending={busy === secret.id}
                aria-disabled={busy !== null}
                onClick={() =>
                  void settle(secret.id, () =>
                    vault.useSaved({ requestId: request.requestId, secretId: secret.id }),
                  )
                }
              />
            ))}
            {tokenPage && (
              <ChoiceRow
                label={`Get ${noun}`}
                description={`Opens ${SECRET_SERVICE_NAME[request.service]} in your browser.`}
                onClick={() => void openExternal(tokenPage)}
              />
            )}
            <ChoiceRow
              label="Deny"
              description={`${agent} won't get it.`}
              sending={busy === 'decline'}
              aria-disabled={busy !== null}
              onClick={() =>
                void settle('decline', () => vault.decline({ requestId: request.requestId }))
              }
            />
          </div>
        </>
      ) : (
        <p className="break-words pb-1.5 text-pretty text-body text-secondary">
          Open DROIDEX on your Mac to paste {request.label} ({request.name}). Secrets are only typed
          where they are stored.
        </p>
      )}
    </Approval>
  );
}
