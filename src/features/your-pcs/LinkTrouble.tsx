import { useState, type ReactNode } from 'react';
import { CircleAlert } from '@droidex/icons';
import { SettingRow } from '../../components/settingsKit';
import { Button } from '../../components/ui/Button';
import { Dialog, DialogActions, DialogTitle } from '../../components/ui/Dialog';
import { thisComputer } from '../../lib/thisComputer';
import { capitalise } from '../projects/projectNames';
import { yourPcsApi } from './yourPcs';

/** The links can't be used until the user starts over. */
export function LinkProblem({ problem }: { problem: string }) {
  const [isStartingOver, setIsStartingOver] = useState(false);
  return (
    <>
      <TroubleRow label="Your PCs can’t be shown" description={problem}>
        <Button
          onClick={() => {
            setIsStartingOver(true);
          }}
        >
          Start over
        </Button>
      </TroubleRow>
      {isStartingOver && (
        <StartOverDialog
          onClose={() => {
            setIsStartingOver(false);
          }}
        />
      )}
    </>
  );
}

/** The state itself can't be read, as when the engine stopped. */
export function StateUnread({ error, onRetry }: { error: string; onRetry: () => void }) {
  return (
    <TroubleRow label="Your PCs can’t be shown" description={error}>
      <Button onClick={onRetry}>Try again</Button>
    </TroubleRow>
  );
}

export function RemovedElsewhere() {
  return (
    <TroubleRow
      label={`Another computer removed ${thisComputer()}`}
      description="They no longer see each other. To link them again, choose Connect this PC."
    />
  );
}

function TroubleRow({
  label,
  description,
  children,
}: {
  label: string;
  description: string;
  children?: ReactNode;
}) {
  return (
    <SettingRow
      icon={
        <CircleAlert className="size-icon-md shrink-0 self-start text-warning" aria-hidden="true" />
      }
      label={label}
      description={description}
    >
      {children}
    </SettingRow>
  );
}

function StartOverDialog({ onClose }: { onClose: () => void }) {
  const [isBusy, setIsBusy] = useState(false);
  const [error, setError] = useState('');
  const startOver = async () => {
    setIsBusy(true);
    setError('');
    const answer = await yourPcsApi().leave();
    setIsBusy(false);
    if (answer.ok) onClose();
    else setError(answer.error);
  };
  return (
    <Dialog role="alertdialog" onClose={onClose} dismissible={!isBusy}>
      <DialogTitle>Start over?</DialogTitle>
      <p className="mt-2 text-pretty text-body text-secondary">
        {capitalise(thisComputer())} forgets all your PCs. To use them again, link each one again.
        Phones and browsers stay.
      </p>
      {error && (
        <p role="alert" className="mt-2 text-caption text-danger">
          {error}
        </p>
      )}
      <DialogActions>
        <Button variant="ghost" disabled={isBusy} onClick={onClose}>
          Cancel
        </Button>
        <Button variant="danger" busy={isBusy} loading={isBusy} onClick={() => void startOver()}>
          Start over
        </Button>
      </DialogActions>
    </Dialog>
  );
}
