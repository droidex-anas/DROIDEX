import { useState, type SyntheticEvent } from 'react';
import { ArrowRight, ShieldCheck } from '@droidex/icons';
import { Button } from '../../src/components/ui/Button';
import { Field, Input } from '../../src/components/ui/Field';
import { GateLayout, GateScreen } from './GateLayout';
import { isStandalone } from './homeScreen';
import { pastedPairingPath } from './pairingLink';

/** Shown until this browser holds the pairing key of the laptop it should open. */
export function Welcome({ handle, error }: { handle: string; error: string }) {
  const [formError, setFormError] = useState('');
  const message = formError || error;
  // A Home Screen app on iPhone starts with storage of its own, so it pairs once from a pasted link.
  const installed = isStandalone();
  let line =
    'Pair it once: on your laptop, open Settings → Remote and scan the code. Then drive every project, chat and terminal from here.';
  if (handle)
    line =
      'On your laptop, open Settings → Remote and scan its pairing code with this device, or open its pairing link here.';
  else if (installed)
    line =
      'This app pairs once, separately from your browser. On your laptop, open Settings → Remote, copy the pairing link and paste it below.';
  return (
    <GateLayout handle={handle || undefined} scene="handle" step={0}>
      <GateScreen
        title={handle ? `Pair this browser with @${handle}` : 'Your laptop, in any browser'}
        line={line}
      >
        <form
          noValidate
          onSubmit={(event: SyntheticEvent<HTMLFormElement>) => {
            event.preventDefault();
            const input = new FormData(event.currentTarget).get('address');
            const path = typeof input === 'string' ? pastedPairingPath(input) : null;
            if (!path) {
              setFormError(
                'Paste the pairing link from Settings → Remote on your laptop, or a username this browser already paired.',
              );
              return;
            }
            // A link to this same page only changes the fragment, which does not reload it.
            const samePage = path.split('#')[0] === window.location.pathname;
            window.location.assign(path);
            if (samePage) window.location.reload();
          }}
        >
          <Field
            label={handle ? 'Paired a different laptop?' : 'Pairing link or username'}
            error={message || undefined}
          >
            <div className="flex gap-2">
              <Input
                name="address"
                className="flex-1"
                placeholder="Pairing link or @username"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                maxLength={300}
                onChange={() => {
                  if (formError) setFormError('');
                }}
              />
              <Button
                type="submit"
                variant="primary"
                size="lg"
                icon={ArrowRight}
                aria-label="Open your laptop"
              />
            </div>
          </Field>
        </form>
        <div className="flex gap-3 rounded-lg bg-surface p-4">
          <ShieldCheck className="mt-0.5 size-icon-md shrink-0 text-secondary" aria-hidden="true" />
          <div className="flex flex-col gap-1">
            <p className="text-body-strong text-primary">Private by design</p>
            <p className="text-body text-secondary">
              Your laptop approves every device, and its pairing code proves this page is talking to
              your laptop.
            </p>
          </div>
        </div>
        <p className="text-caption text-muted">
          No account. No cloud agents. Keep DROIDEX open on your laptop.
        </p>
      </GateScreen>
    </GateLayout>
  );
}
