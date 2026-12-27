import { Phone } from '@droidex/icons';
import type { SimulatorState } from '@droidex/protocol';
import { useStoreDispatch, useStoreSelector } from '../../hooks/useStore';
import { useSimulatorShown, useSimulatorState } from '../../lib/simulator';
import { SimulatorScreen } from '../simulator/SimulatorScreen';
import { Button } from '../ui/Button';
import { Menu } from '../ui/Menu';
import { ScreenCard, ScreenMark, ScreenMenu, ScreenNotice } from './ScreenCard';

/**
 * The simulator a turn worked in, as one card in the transcript. The live
 * screen is on the card, unless the Simulator pane already shows it.
 */
export default function SimulatorCard({
  appSessionId,
  app,
  doing,
  working,
  ended,
}: {
  appSessionId: string;
  /** The app the turn worked in, once a call has named it. */
  app?: string;
  /** The step in flight, such as "Tapping Scan pairing code". */
  doing: string | null;
  /** The card's turn is still running. */
  working: boolean;
  /** A later turn has begun, so what is on screen now is no longer this card's. */
  ended: boolean;
}) {
  const dispatch = useStoreDispatch();
  // Open shows the pane of the chat on screen, so only that chat's cards offer it.
  const inActiveChat = useStoreSelector((state) => state.activeAppSessionId === appSessionId);
  const state = useSimulatorState(appSessionId);
  const inPane = useSimulatorShown(appSessionId);
  // An ended card is about its own turn, not about the device the chat has now.
  const device = ended ? undefined : state?.device;

  return (
    <ScreenCard
      mark={
        <ScreenMark>
          <Phone aria-hidden className="size-icon-md" />
        </ScreenMark>
      }
      title={app ?? device?.name ?? 'iOS app'}
      detail={app && device ? `${device.name} · Simulator` : 'Simulator'}
      doing={working ? doing : null}
      working={working}
      actions={
        <>
          {inActiveChat && (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                dispatch({ type: 'OPEN_UTILITY_TOOL', tool: 'simulator' });
              }}
            >
              Open
            </Button>
          )}
          <ScreenMenu label="Simulator options">
            <Menu.Item
              onSelect={() => {
                dispatch({ type: 'OPEN_SETTINGS', request: { tab: 'Computer use' } });
              }}
            >
              Which apps agents may build
            </Menu.Item>
          </ScreenMenu>
        </>
      }
      screen={
        state && device && !inPane ? <CardScreen state={state} udid={device.udid} /> : undefined
      }
    />
  );
}

function CardScreen({ state, udid }: { state: SimulatorState; udid: string }) {
  const notice = NOTICES[state.phase];
  if (notice)
    return (
      <ScreenNotice icon={<Phone aria-hidden className="size-icon-md" />}>{notice}</ScreenNotice>
    );
  return (
    <div role="img" aria-label="Agent’s simulator" className="absolute inset-0 p-2">
      <SimulatorScreen key={udid} state={state} udid={udid} />
    </div>
  );
}

const NOTICES: Partial<Record<SimulatorState['phase'], string>> = {
  starting: 'Starting the simulator…',
  off: 'The simulator is off.',
  lost: 'Open the simulator to get its picture back.',
};
