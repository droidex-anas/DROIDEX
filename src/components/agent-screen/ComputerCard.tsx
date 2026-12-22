import type { TranscriptEvent } from '@droidex/protocol';
import { callInFlight } from '../../lib/callInFlight';
import { describeComputerUse } from '../../lib/computerUseTool';
import { MacAppIcon } from '../MacAppIcon';
import { ComputerScreen } from './ComputerScreen';
import { ScreenCard } from './ScreenCard';

/** The Mac app a turn worked in, as one card in the transcript. */
export function ComputerCard({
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
  const steps = events.flatMap((event) => stepOf(event) ?? []);
  const app = steps.findLast((step) => step.app)?.app;
  const inFlight = working ? callInFlight(events) : undefined;
  const step = inFlight && stepOf(inFlight);
  const doing = step ? `${step.verbs[1]} ${step.app}`.trim() : 'Using an app on your Mac';
  return (
    <ScreenCard
      title={app ?? 'An app on your Mac'}
      detail={
        <>
          {app && (
            <span className="mr-1.5">
              <MacAppIcon app={{ name: app }} />
            </span>
          )}
          Computer use
        </>
      }
      doing={inFlight ? doing : null}
      working={working}
      screen={ended ? undefined : <ComputerScreen events={events} app={app} working={working} />}
    />
  );
}

function stepOf({ kind, toolArgs }: TranscriptEvent) {
  return kind === 'tool_call' && toolArgs && typeof toolArgs === 'object'
    ? describeComputerUse(toolArgs as Record<string, unknown>)
    : null;
}
