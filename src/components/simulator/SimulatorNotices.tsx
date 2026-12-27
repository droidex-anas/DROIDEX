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
  const [isRestoring, setIsRestoring] = useState(false);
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
      {/* What was dismissed about one run is not about the next, which builds first. */}
      {run && (
        <RunNotice key={run.state} run={run} onCancel={onCancelRun} onAskToFix={onAskToFix} />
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

function RunNotice({
  run,
  onCancel,
  onAskToFix,
}: {
  run: SimulatorRun;
  onCancel: () => void;
  onAskToFix: (errors: string) => void;
}) {
  const [isDismissed, setIsDismissed] = useState(false);
  const dismiss = () => {
    setIsDismissed(true);
  };
  if (isDismissed) return null;
  if (run.state === 'building')
    return <Notice action={{ label: 'Cancel', onClick: onCancel }}>Building {run.scheme}…</Notice>;
  if (run.state === 'running' && !run.traced)
    return <Notice onDismiss={dismiss}>Exact source is off for this build.</Notice>;
  if (run.state !== 'failed') return null;
  return (
    <Notice
      problem
      action={{
        label: 'Ask the agent to fix it',
        onClick: () => {
          onAskToFix(run.errors.map(describeError).join('\n'));
          dismiss();
        },
      }}
      onDismiss={dismiss}
    >
      {run.errors.length > 0 ? describeError(run.errors[0]) : 'The app did not build.'}
    </Notice>
  );
}
