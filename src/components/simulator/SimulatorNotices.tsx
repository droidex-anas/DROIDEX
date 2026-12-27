import { useState } from 'react';
import type { SimulatorBuildError, SimulatorRun, SimulatorState } from '@droidex/protocol';
import { Button } from '../ui/Button';
import { Dialog, DialogActions, DialogBody, DialogTitle } from '../ui/Dialog';
import { Notice } from '../ui/Notice';

const describeError = ({ file, line, message }: SimulatorBuildError) =>
  file ? `${file}${line === undefined ? '' : `:${String(line)}`}: ${message}` : message;

/** What the user should know about the simulator, said over it so that it keeps its place. */
export function SimulatorNotices({
  state: { device, phase, input, run },
  onCancelRun,
  onAskToFix,
  onRestoreInput,
}: {
  state: SimulatorState;
  onCancelRun: () => void;
  onAskToFix: (errors: string) => void;
  onRestoreInput: () => void;
}) {
  const [dismissed, setDismissed] = useState<SimulatorRun | null>(null);
  const [isRestoring, setIsRestoring] = useState(false);
  const failed = run?.state === 'failed' && run !== dismissed ? run : null;
  return (
    <div className="pointer-events-none absolute inset-x-3 top-3 flex flex-col items-center gap-2">
      {phase === 'reconnecting' && <Notice>Getting the picture back…</Notice>}
      {input === 'device-hub' && device && (
        <Notice
          action={{
            label: 'Take over',
            onClick: () => {
              setIsRestoring(true);
            },
          }}
        >
          Apple’s Device Hub has this simulator’s touch and keyboard.
        </Notice>
      )}
      {run?.state === 'building' && (
        <Notice action={{ label: 'Cancel', onClick: onCancelRun }}>Building {run.scheme}…</Notice>
      )}
      {failed && (
        <Notice
          problem
          action={{
            label: 'Ask the agent to fix it',
            onClick: () => {
              onAskToFix(failed.errors.map(describeError).join('\n'));
              setDismissed(failed);
            },
          }}
          onDismiss={() => {
            setDismissed(failed);
          }}
        >
          {failed.errors.length > 0 ? describeError(failed.errors[0]) : 'The app did not build.'}
        </Notice>
      )}
      {isRestoring && device && (
        <Dialog
          onClose={() => {
            setIsRestoring(false);
          }}
        >
          <DialogTitle>Take over {device.name}?</DialogTitle>
          <DialogBody className="text-body text-secondary">
            Its open apps close, and Device Hub can no longer touch it until it is reopened there.
          </DialogBody>
          <DialogActions>
            <Button
              variant="ghost"
              onClick={() => {
                setIsRestoring(false);
              }}
            >
              Cancel
            </Button>
            <Button
              variant="primary"
              onClick={() => {
                setIsRestoring(false);
                onRestoreInput();
              }}
            >
              Take over
            </Button>
          </DialogActions>
        </Dialog>
      )}
    </div>
  );
}
