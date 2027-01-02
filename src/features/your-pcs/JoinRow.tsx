import { useState, type ReactNode } from 'react';
import type { YourPcs } from '@droidex/protocol/wire';
import { SettingRow } from '../../components/settingsKit';
import { Button } from '../../components/ui/Button';
import { Input } from '../../components/ui/Field';
import { yourPcsApi } from './yourPcs';

/** Links this PC with a link made on another one. */
export function JoinRow({ joining }: { joining: YourPcs['joining'] }) {
  const [link, setLink] = useState('');
  const [error, setError] = useState('');
  const join = async () => {
    setError('');
    const answer = await yourPcsApi().join({ link });
    if (answer.ok) setLink('');
    else setError(answer.error);
  };
  let help: ReactNode = 'Paste a link you made there.';
  if (joining === 'connecting') help = 'Connecting. This takes a few seconds.';
  if (joining === 'waiting')
    help = <span className="text-warning">Now choose Allow on the other PC.</span>;
  if (error)
    help = (
      <span role="alert" className="text-danger">
        {error}
      </span>
    );
  return (
    <SettingRow label="Link it to another PC" description={help}>
      <form
        className="flex w-80 max-w-full gap-2 phone:w-full"
        onSubmit={(event) => {
          event.preventDefault();
          void join();
        }}
      >
        <Input
          aria-label="Link from another PC"
          value={link}
          placeholder={joining ? 'Link in use' : 'Paste the link'}
          disabled={joining !== null}
          spellCheck={false}
          autoComplete="off"
          onChange={(event) => {
            setLink(event.target.value);
            setError('');
          }}
        />
        <Button
          type="submit"
          loading={joining !== null}
          disabled={joining !== null || link.trim() === ''}
        >
          Link
        </Button>
      </form>
    </SettingRow>
  );
}
