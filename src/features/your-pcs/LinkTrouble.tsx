import { useState, type ReactNode } from 'react';
import { CircleAlert } from '@droidex/icons';
import { SettingRow } from '../../components/settingsKit';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { Dialog, DialogActions, DialogTitle } from '../../components/ui/Dialog';
import { yourPcsApi } from './yourPcs';

/** The links can't be used until the user starts over. */
export function LinkProblem({ problem }: { problem: string }) {
  const [isStartingOver, setIsStartingOver] = useState(false);
  return (
    <>
      <TroubleCard label="Your links can’t be opened" description={problem}>
        <Button
          onClick={() => {
            setIsStartingOver(true);
          }}
        >
          Start over
        </Button>
      </TroubleCard>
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
    <TroubleCard label={error}>
      <Button onClick={onRetry}>Try again</Button>
    </TroubleCard>
  );
}

export function RemovedElsewhere() {
  return (
    <TroubleCard
      label="Another computer removed this PC"
      description="They no longer see each other. To link them again, make a new link there and paste it below."
    />
  );
}

function TroubleCard({
  label,
  description,
  children,
}: {
  label: string;
  description?: string;
  children?: ReactNode;
}) {
  return (
    <Card>
      <SettingRow
        icon={
          <CircleAlert
            className="size-icon-md shrink-0 self-start text-warning"
            aria-hidden="true"
          />
        }
        label={label}
        description={description}
      >
        {children}
      </SettingRow>
    </Card>
  );
}

function StartOverDialog({ onClose }: { onClose: () => void }) {
  const [isBusy, setIsBusy] = useState(false);
  const [error, setError] = useState('');
  const startOver = async () => {
    setIsBusy(true);
    const answer = await yourPcsApi().leave();
    setIsBusy(false);
    if (answer.ok) onClose();
    else setError(answer.error);
  };
  return (
    <Dialog role="alertdialog" onClose={onClose} dismissible={!isBusy}>
      <DialogTitle>Start over?</DialogTitle>
      <p className="mt-2 text-pretty text-body text-secondary">
        This PC forgets all your PCs. To use them again, link each one again.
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
        <Button variant="danger" loading={isBusy} onClick={() => void startOver()}>
          Start over
        </Button>
      </DialogActions>
    </Dialog>
  );
}
