import { githubPrUrl, type TranscriptEvent } from '@droidex/protocol';

const OPENS_PR = /\bgh\s+pr\s+create\b/;
/** The rest of a command line, with a quoted text such as a title taken as a whole. */
const REST = String.raw`(?:\\\n|"[^"]*"|'[^']*'|[^"'\n])*\s`;
/** Opens one here, and does not only name the command, as a search for these words does. */
const RUNS_CREATE = new RegExp(
  String.raw`(?:^|[;&|(\n])\s*(?:rtk\s+)?gh\s+pr\s+create\b` +
    String.raw`(?!${REST}(?:-h|--help|--dry-run|-w|--web|-R|--repo)\b)` +
    String.raw`(?:${REST}(?:-H|--head)[\s=]["']?([^\s"']+))?`,
);
/** All Devin says of a command that worked. */
const NO_OUTPUT = 'Exited with code 0';
const LINK = /https:\/\/github\.com\/\S+\/pull\/\d+/;

/**
 * Reports each PR a chat opens with `gh pr create`, by the link the command
 * prints. Devin does not pass on what a command printed, so its come with the branch
 * the command names, if any.
 */
export function openedPullRequests(
  opened: (appSessionId: string, pr?: string) => void,
): (event: TranscriptEvent) => void {
  const creating = new Map<string, RegExpExecArray | undefined>();
  return (event) => {
    if (event.role !== 'primary' || !event.toolUseId) return;
    if (event.kind === 'tool_call' && findInCommand(event.toolArgs, OPENS_PR))
      creating.set(event.toolUseId, findInCommand(event.toolArgs, RUNS_CREATE));
    if (event.kind !== 'tool_result' || !creating.has(event.toolUseId)) return;
    const ran = creating.get(event.toolUseId);
    creating.delete(event.toolUseId);
    if (event.isError) return;
    const url = LINK.exec(event.text ?? '')?.[0];
    if (url && githubPrUrl.test(url)) opened(event.appSessionId, url);
    else if (ran && event.text === NO_OUTPUT) opened(event.appSessionId, ran[1]);
  };
}

/** The command sits under a different argument in each harness. */
export function findInCommand(args: unknown, pattern: RegExp): RegExpExecArray | undefined {
  if (typeof args !== 'object' || args === null) return undefined;
  const { command, cmd, script } = args as Record<string, unknown>;
  for (const text of [command, cmd, script]) {
    const found = typeof text === 'string' && pattern.exec(text);
    if (found) return found;
  }
  return undefined;
}
