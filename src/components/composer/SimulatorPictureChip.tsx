import { Phone, X } from '@droidex/icons';
import { leaveSimulatorOut, useSimulatorShared, useSimulatorState } from '../../lib/simulator';
import { Button } from '../ui/Button';
import { Tooltip } from '../ui/Tooltip';

/** Says that the prompt takes a picture of the simulator beside the chat along. */
export function SimulatorPictureChip({ appSessionId }: { appSessionId: string }) {
  return useSimulatorShared(appSessionId) ? <SharedPicture appSessionId={appSessionId} /> : null;
}

function SharedPicture({ appSessionId }: { appSessionId: string }) {
  const device = useSimulatorState(appSessionId)?.device;
  if (!device) return null;
  return (
    <div className="mx-1.5 mt-1.5 flex items-center rounded-md bg-text/5">
      <span className="flex h-control-sm min-w-0 flex-1 items-center gap-2 pl-2.5 text-body text-secondary">
        <Phone className="size-icon-sm shrink-0 text-muted" aria-hidden="true" />
        <span className="truncate">The agent sees {device.name} as you send this</span>
      </span>
      <Tooltip label="Send without the picture">
        <Button
          variant="ghost"
          size="sm"
          icon={X}
          aria-label="Send without the picture"
          onClick={() => {
            leaveSimulatorOut(appSessionId);
          }}
        />
      </Tooltip>
    </div>
  );
}
