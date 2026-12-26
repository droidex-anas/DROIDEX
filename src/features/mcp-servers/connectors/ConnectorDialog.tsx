import { useId, useState, type ReactNode } from 'react';
import type { ConnectorInput } from '@droidex/protocol';

import { Button } from '../../../components/ui/Button';
import { Dialog, DialogActions, DialogBody, DialogTitle } from '../../../components/ui/Dialog';
import type { ConnectorRequests } from './useConnectorRequests';

/**
 * A form that connects one service. It stays open while the user signs in, so what
 * they typed is still there if the service turns it down.
 */
export function ConnectorDialog({
  title,
  description,
  requestKey,
  submitLabel,
  requests,
  input,
  onClose,
  children,
}: {
  title: string;
  description: string;
  requestKey: string;
  submitLabel: string;
  requests: ConnectorRequests;
  /** What to connect. It throws with what is still missing. */
  input: () => ConnectorInput;
  onClose: () => void;
  children: ReactNode;
}) {
  const [problem, setProblem] = useState<string>();
  const descriptionId = useId();
  const isWaiting = requests.isWaiting(requestKey);

  const submit = async () => {
    setProblem(undefined);
    try {
      await requests.connect(requestKey, input());
      onClose();
    } catch (error) {
      setProblem(error instanceof Error ? error.message : String(error));
    }
  };
  const close = () => {
    if (isWaiting) requests.cancel(requestKey);
    onClose();
  };

  return (
    <Dialog size="form" onClose={close} aria-describedby={descriptionId} aria-busy={isWaiting}>
      <form
        className="flex min-h-0 flex-col"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <DialogTitle>{title}</DialogTitle>
        <p id={descriptionId} className="mt-1 text-pretty text-body text-secondary">
          {description}
        </p>
        <DialogBody className="mt-3">{children}</DialogBody>
        <DialogActions>
          <p
            role={problem ? 'alert' : 'status'}
            className={`min-w-0 flex-1 text-pretty text-body ${problem ? 'text-danger' : 'text-muted'}`}
          >
            {isWaiting ? 'Finish signing in in your browser.' : problem}
          </p>
          <Button variant="ghost" onClick={close}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" loading={isWaiting} disabled={isWaiting}>
            {submitLabel}
          </Button>
        </DialogActions>
      </form>
    </Dialog>
  );
}
