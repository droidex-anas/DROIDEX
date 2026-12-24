import type { ChildSessionSummary, TranscriptEvent } from '@droidex/protocol';
import { describeTool } from './activityDigest';
import { firstLine } from './firstLine';

/** One line on where an agent stands: the step it is on while it works, and why
    it failed. Empty when its harness reported neither, and once it is done. */
export function agentStep(agent: ChildSessionSummary, latest: TranscriptEvent | undefined): string {
  const told = firstLine(agent.activity?.preview ?? '');
  if (agent.status === 'failed') return told;
  if (agent.status !== 'running' || agent.queued) return '';
  // Steps that stream are the freshest word. The rest reach the transcript only
  // while someone reads that agent, so its harness's own report is.
  if (agent.streamFidelity === 'state' || !latest) return told;
  return stepOf(latest);
}

function stepOf(event: TranscriptEvent): string {
  switch (event.kind) {
    case 'tool_call':
      return describeTool(event);
    case 'thinking':
      return 'Thinking';
    case 'text':
      return 'Writing';
    default:
      return 'Working';
  }
}
