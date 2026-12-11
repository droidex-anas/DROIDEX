// A small card over the draft the first time a prompt names Figma while no
// Figma token is saved: connect right here, or dismiss it for good. It never
// takes focus, so typing carries on around it.

import { useState } from 'react';
import { X } from '@droidex/icons';
import { useFigmaToken } from '../../hooks/useFigmaToken';
import { isDesktop } from '../../lib/desktop';
import { getLocalStorage } from '../../lib/localStorage';
import { toast } from '../../lib/toast';
import { FigmaLogo } from '../FigmaLogo';
import { FigmaTokenGuideButton } from '../FigmaTokenSetting';
import { Button } from '../ui/Button';
import { Input } from '../ui/Field';

const DISMISSED_KEY = 'droidex.figmaNudgeDismissed';
const MENTIONS_FIGMA = /figma/i;

/** Mounts the card only once the draft names Figma, so a plain prompt never asks main about the token. */
export function FigmaComposerNudge({ draft }: { draft: string }) {
  const [dismissed, setDismissed] = useState(
    () => getLocalStorage()?.getItem(DISMISSED_KEY) === '1',
  );
  if (dismissed || !isDesktop() || !MENTIONS_FIGMA.test(draft)) return null;
  return (
    <ConnectCard
      onDismiss={() => {
        getLocalStorage()?.setItem(DISMISSED_KEY, '1');
        setDismissed(true);
      }}
    />
  );
}

function ConnectCard({ onDismiss }: { onDismiss: () => void }) {
  const token = useFigmaToken();
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState(false);
  if (token.saved !== false) return null;

  const connect = async () => {
    setBusy(true);
    if (await token.save(value))
      toast.success('Figma connected. Paste a frame link on a canvas to import it.');
    setBusy(false);
  };

  return (
    <form
      aria-label="Connect Figma"
      className="mx-3 mt-3 flex flex-col gap-2.5 rounded-xl bg-bg/60 p-3"
      onSubmit={(event) => {
        event.preventDefault();
        if (value.trim() !== '') void connect();
      }}
    >
      <div className="flex items-start gap-3">
        <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-text/5">
          <FigmaLogo size={16} />
        </span>
        <div className="flex min-w-0 flex-1 flex-col">
          <p className="text-body-strong text-primary">Connect Figma</p>
          <p className="text-caption text-muted">
            Add your Figma token once so your agent and canvas can import frames. It stays encrypted
            on this computer.
          </p>
        </div>
        <Button variant="ghost" size="sm" icon={X} aria-label="Not now" onClick={onDismiss} />
      </div>
      <div className="flex items-center gap-2">
        <Input
          variant="compact"
          type="password"
          autoComplete="off"
          spellCheck={false}
          aria-label="Figma personal access token"
          placeholder="Paste your figd_… token"
          value={value}
          disabled={busy}
          onChange={(event) => {
            setValue(event.target.value);
          }}
        />
        <Button
          type="submit"
          variant="primary"
          size="sm"
          loading={busy}
          disabled={value.trim() === '' || busy}
        >
          Connect
        </Button>
      </div>
      <div className="-ml-2.5 -mb-1">
        <FigmaTokenGuideButton />
      </div>
    </form>
  );
}
