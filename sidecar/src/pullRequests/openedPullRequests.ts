import { githubPrUrl, type TranscriptEvent } from '@droidex/protocol';

const OPENS_PR = /\bgh\s+pr\s+create\b/;
/** Runs it, and does not only name it, as a search for these words does. */
const RUNS_CREATE = /(?:^|[;&|(\n])\s*(?:rtk\s+)?gh\s+pr\s+create\b/;
/** All Devin says of a command that worked. */
const NO_OUTPUT = 'Exited with code 0';
const LINK = /https:\/\/github\.com\/\S+\/pull\/\d+/;

/**
 * Reports each PR a chat opens with `gh pr create`, by the link the command
 * prints. Devin does not pass on what a command printed, so its come without one.
 */
export function openedPullRequests(
  opened: (appSessionId: string, prUrl?: string) => void,
): (event: TranscriptEvent) => void {
  const creating = new Map<string, boolean>();
  return (event) => {
    if (event.role !== 'primary' || !event.toolUseId) return;
    if (event.kind === 'tool_call' && matches(event.toolArgs, OPENS_PR))
      creating.set(event.toolUseId, matches(event.toolArgs, RUNS_CREATE));
    const ran = creating.get(event.toolUseId);
    if (event.kind !== 'tool_result' || ran === undefined) return;
    creating.delete(event.toolUseId);
    if (event.isError) return;
    const url = LINK.exec(event.text ?? '')?.[0];
    if (url && githubPrUrl.test(url)) opened(event.appSessionId, url);
    else if (ran && event.text === NO_OUTPUT) opened(event.appSessionId);
  };
}

/** The command sits under a different argument in each harness. */
function matches(args: unknown, pattern: RegExp): boolean {
  if (typeof args !== 'object' || args === null) return false;
  const { command, cmd, script } = args as Record<string, unknown>;
  return [command, cmd, script].some((text) => typeof text === 'string' && pattern.test(text));
}
