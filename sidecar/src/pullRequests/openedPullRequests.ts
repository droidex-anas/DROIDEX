import { githubPrUrl, type TranscriptEvent } from '@droidex/protocol';

const OPENS_PR = /\bgh\s+pr\s+create\b/;
const LINK = /https:\/\/github\.com\/\S+\/pull\/\d+/;

/**
 * Reports each PR a chat opens with `gh pr create`, by the link the command
 * prints. Devin does not pass on what a command printed, so its come without one.
 */
export function openedPullRequests(
  opened: (appSessionId: string, prUrl?: string) => void,
): (event: TranscriptEvent) => void {
  const creating = new Set<string>();
  return (event) => {
    if (event.role !== 'primary' || !event.toolUseId) return;
    if (event.kind === 'tool_call' && opensPr(event.toolArgs)) creating.add(event.toolUseId);
    if (event.kind !== 'tool_result' || !creating.delete(event.toolUseId) || event.isError) return;
    const url = LINK.exec(event.text ?? '')?.[0];
    opened(event.appSessionId, url && githubPrUrl.test(url) ? url : undefined);
  };
}

/** The command sits under a different argument in each harness. */
function opensPr(args: unknown): boolean {
  if (typeof args !== 'object' || args === null) return false;
  const { command, cmd, script } = args as Record<string, unknown>;
  return [command, cmd, script].some((text) => typeof text === 'string' && OPENS_PR.test(text));
}
