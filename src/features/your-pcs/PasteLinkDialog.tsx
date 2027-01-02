import { useState, type ReactNode } from 'react';
import type { YourPcs, YourPcsAnswers } from '@droidex/protocol/wire';
import { Button } from '../../components/ui/Button';
import { Dialog, DialogActions, DialogBody, DialogTitle } from '../../components/ui/Dialog';
import { Input } from '../../components/ui/Field';
import { thisComputer } from '../../lib/thisComputer';
import { capitalise } from '../projects/projectNames';
import { PcPicture } from './PcPicture';
import type { useJoin } from './yourPcs';

/** The other end of "Add a PC": takes the link made there. Closing it doesn't stop the linking. */
export function PasteLinkDialog({
  state,
  join: { joined, error, join, reset },
  onClose,
}: {
  state: YourPcs;
  join: ReturnType<typeof useJoin>;
  onClose: () => void;
}) {
  return (
    <Dialog size="form" step={joined ? 'joined' : 'paste'} onClose={onClose}>
      {joined ? (
        <Joined here={state.name} joined={joined} onClose={onClose} />
      ) : (
        <PasteLink state={state} error={error} onJoin={join} onEdit={reset} onClose={onClose} />
      )}
    </Dialog>
  );
}

function PasteLink({
  state: { name, joining },
  error,
  onJoin,
  onEdit,
  onClose,
}: {
  state: YourPcs;
  error: string;
  onJoin: (link: string) => Promise<void>;
  onEdit: () => void;
  onClose: () => void;
}) {
  const [link, setLink] = useState('');
  let help: ReactNode = 'Works once, for ten minutes.';
  if (joining === 'connecting') help = 'Connecting. This takes a few seconds.';
  if (joining === 'waiting')
    help = <span className="text-warning">Now choose Allow on the other computer.</span>;
  if (error)
    help = (
      <span role="alert" className="text-danger">
        {error}
      </span>
    );
  return (
    <>
      <DialogTitle>Paste a link</DialogTitle>
      <DialogBody>
        <div className="mt-2">
          <PcPicture
            here={name}
            there="Your other computer"
            kind="computer"
            stage={joining === 'waiting' ? 'asking' : 'waiting'}
          />
        </div>
        <p className="mt-4 text-pretty text-body text-secondary">
          Make one on the other computer under Add a PC, then paste it here.
        </p>
        <form
          className="mt-3 flex gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            void onJoin(link);
          }}
        >
          <Input
            aria-label="Link from the other computer"
            value={link}
            placeholder={joining ? 'Link in use' : 'Paste the link'}
            disabled={joining !== null}
            spellCheck={false}
            autoComplete="off"
            onChange={(event) => {
              setLink(event.target.value);
              onEdit();
            }}
          />
          <Button
            type="submit"
            variant="primary"
            loading={joining !== null}
            disabled={joining !== null || link.trim() === ''}
          >
            Link
          </Button>
        </form>
        <p className="mt-2 text-pretty text-caption text-muted">{help}</p>
      </DialogBody>
      <DialogActions>
        <Button onClick={onClose}>Close</Button>
      </DialogActions>
    </>
  );
}

function Joined({
  here,
  joined: { name, kind },
  onClose,
}: {
  here: string;
  joined: YourPcsAnswers['join'];
  onClose: () => void;
}) {
  return (
    <>
      <DialogTitle className="[overflow-wrap:anywhere]">{name} is linked</DialogTitle>
      <DialogBody>
        <div className="mt-2">
          <PcPicture here={here} there={name} kind="computer" stage="linked" />
        </div>
        <p className="mt-4 text-pretty text-body text-secondary">
          {kind === 'worker'
            ? `${capitalise(thisComputer())} is a worker. It runs work for your computers, and can’t ask other PCs.`
            : `Each of the two can control the other. You can turn that off under Control ${thisComputer()}.`}
        </p>
      </DialogBody>
      <DialogActions>
        <Button variant="primary" autoFocus onClick={onClose}>
          Done
        </Button>
      </DialogActions>
    </>
  );
}
