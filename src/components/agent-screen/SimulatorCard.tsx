import { Phone } from '@droidex/icons';
import { isRecord, type SimulatorState, type TranscriptEvent } from '@droidex/protocol';
import { useStoreDispatch, useStoreSelector } from '../../hooks/useStore';
import { callInFlight } from '../../lib/callInFlight';
import { useSimulatorShown, useSimulatorState } from '../../lib/simulator';
import { describeSimulatorCall, simulatorAppIn } from '../../lib/simulatorTool';
import { SimulatorScreen } from '../simulator/SimulatorScreen';
import { Button } from '../ui/Button';
import { Menu } from '../ui/Menu';
import { ScreenCard, ScreenMark, ScreenMenu, ScreenNotice } from './ScreenCard';

/**
 * The simulator a turn worked in, as one card in the transcript. The live
 * screen is on the card, unless the Simulator pane already shows it.
 */
export default function SimulatorCard({
  events,
  working,
  ended,
}: {
  /** The turn's simulator calls and their results, in order. */
  events: TranscriptEvent[];
  /** The card's turn is still running. */
  working: boolean;
  /** A later turn has begun, so what is on screen now is no longer this card's. */
  ended: boolean;
}) {
  const { appSessionId } = events[0];
  const dispatch = useStoreDispatch();
  // Open shows the pane of the chat on screen, so only that chat's cards offer it.
  const inActiveChat = useStoreSelector((state) => state.activeAppSessionId === appSessionId);
  const state = useSimulatorState(appSessionId);
  const inPane = useSimulatorShown(appSessionId);
  // An ended card is about its own turn, not about the device the chat has now.
  const device = ended ? undefined : state?.device;
  const app = events
    .map(({ kind, text }) => (kind === 'tool_result' && text ? simulatorAppIn(text) : undefined))
    .findLast(Boolean);

  return (
    <ScreenCard
      mark={
        <ScreenMark>
          <Phone aria-hidden className="size-icon-md" />
        </ScreenMark>
      }
      title={app ?? device?.name ?? 'iOS app'}
      detail={app && device ? `${device.name} · Simulator` : 'Simulator'}
      doing={working ? doingIn(events) : null}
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

/** The step in flight, such as "Building Pocket". */
function doingIn(events: TranscriptEvent[]): string | null {
  const call = callInFlight(events);
  if (!isRecord(call?.toolArgs)) return null;
  const step = describeSimulatorCall(call.toolName, call.toolArgs);
  return step && [step.verbs[1], step.thing, step.object].filter(Boolean).join(' ');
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
