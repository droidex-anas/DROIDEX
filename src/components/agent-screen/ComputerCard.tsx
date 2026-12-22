import type { TranscriptEvent } from '@droidex/protocol';
import { ComputerUse } from '@droidex/icons';
import { useStoreDispatch } from '../../hooks/useStore';
import { callInFlight } from '../../lib/callInFlight';
import { describeComputerUse } from '../../lib/computerUseTool';
import { MacAppIcon } from '../MacAppIcon';
import { ComputerScreen } from './ComputerScreen';
import { Menu } from '../ui/Menu';
import { ScreenCard, ScreenMark, ScreenMenu } from './ScreenCard';

/** The Mac app a turn worked in, as one card in the transcript. */
export default function ComputerCard({
  events,
  working,
  ended,
}: {
  /** The turn's computer use calls and their results, in order. */
  events: TranscriptEvent[];
  /** The card's turn is still running. */
  working: boolean;
  /** A later turn has begun, so what is on screen now is no longer this card's. */
  ended: boolean;
}) {
  const dispatch = useStoreDispatch();
  const steps = events.flatMap((event) => stepOf(event) ?? []);
  const app = steps.findLast((step) => step.app)?.app;
  const inFlight = working ? callInFlight(events) : undefined;
  const step = inFlight && stepOf(inFlight);
  const doing = step ? `${step.verbs[1]} ${step.app}`.trim() : 'Using an app on your Mac';
  return (
    <ScreenCard
      mark={
        app ? (
          <MacAppIcon app={{ name: app }} size={32} />
        ) : (
          <ScreenMark>
            <ComputerUse aria-hidden className="size-icon-md" />
          </ScreenMark>
        )
      }
      title={app ?? 'An app on your Mac'}
      detail="Computer use"
      doing={inFlight ? doing : null}
      working={working}
      actions={
        <ScreenMenu label="App options">
          <Menu.Item
            onSelect={() => {
              dispatch({ type: 'OPEN_SETTINGS', request: { tab: 'Computer use' } });
            }}
          >
            What agents may do in apps
          </Menu.Item>
        </ScreenMenu>
      }
      screen={ended ? undefined : <ComputerScreen events={events} app={app} working={working} />}
    />
  );
}

function stepOf({ kind, toolArgs }: TranscriptEvent) {
  return kind === 'tool_call' && toolArgs && typeof toolArgs === 'object'
    ? describeComputerUse(toolArgs as Record<string, unknown>)
    : null;
}
