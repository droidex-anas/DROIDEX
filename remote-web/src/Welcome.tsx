import { useState, type SyntheticEvent } from 'react';
import { ArrowRight } from '@droidex/icons';
import { pairingLink, readPairingLink } from '../../packages/remote/src/index';
import { Button } from '../../src/components/ui/Button';
import { Field, Input } from '../../src/components/ui/Field';
import { GateLayout, GateScreen } from './GateLayout';
import { isStandalone } from './homeScreen';

/** Shown until this browser holds the pairing key of the laptop it should open. */
export function Welcome({ handle, error }: { handle: string; error: string }) {
  const [formError, setFormError] = useState('');
  const message = formError || error;
  // A Home Screen app on iPhone starts with storage of its own, so it pairs once from a pasted link.
  const installed = isStandalone();
  let line =
    'Pair it once: on your laptop, open Settings → Connections and scan the code. Then every project, chat and terminal is here too.';
  if (handle)
    line =
      'On your laptop, open Settings → Connections and scan its pairing code with this device, or open its pairing link here.';
  else if (installed)
    line =
      'This app pairs once, separately from your browser. On your laptop, open Settings → Connections, copy the pairing link and paste it below.';
  return (
    <GateLayout handle={handle || undefined} scene="pair">
      <GateScreen
        title={handle ? `Pair this browser with @${handle}` : 'Your laptop, from here'}
        line={line}
      >
        <form
          noValidate
          className="text-left"
          onSubmit={(event: SyntheticEvent<HTMLFormElement>) => {
            event.preventDefault();
            const input = new FormData(event.currentTarget).get('address');
            const link = typeof input === 'string' ? readPairingLink(input) : null;
            if (!link) {
              setFormError(
                'Paste the pairing link from Settings → Connections on your laptop, or a username this browser already paired.',
              );
              return;
            }
            // A link to this same page only changes the fragment, which does not reload it.
            const path = `/${link.handle}`;
            const samePage = path === window.location.pathname;
            window.location.assign(
              link.pin ? pairingLink('', link.handle, link.pin, link.invite) : path,
            );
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
                className="flex-1 phone:h-control-touch"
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
                className="phone:size-control-touch"
                icon={ArrowRight}
                aria-label="Open your laptop"
              />
            </div>
          </Field>
        </form>
        <p className="text-caption text-pretty text-muted">
          No account and no cloud agents. Your laptop approves every device and does the work, so
          keep DROIDEX open there.
        </p>
      </GateScreen>
    </GateLayout>
  );
}
