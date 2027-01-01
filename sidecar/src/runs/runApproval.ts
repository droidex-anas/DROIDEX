import { basename } from 'node:path';
import { errMsg } from '../errors.js';
import type { McpToolCall, ProviderApprovalRequest } from '../providers/interactions.js';
import type { RemoteRuns } from './runClient.js';
import { runOnInput } from './runTools.js';

/**
 * What the card says of one run. Without a signature there is nothing to allow for
 * good, and a new default PC is asked about each time.
 */
async function show(input: unknown, runs: RemoteRuns, appSessionId: string) {
  const title = 'Run a command on another PC';
  const parsed = runOnInput.safeParse(input);
  if (!parsed.success) return { title, detail: JSON.stringify(input) };
  const { command, always } = parsed.data;
  try {
    const { folder, project, pc } = await runs.target(appSessionId, parsed.data);
    const note = always ? '\nThis project runs there from now on.' : '';
    return {
      title: `Run on ${pc.name}`,
      detail: `${command}\n\nPC: ${pc.name}\nFolder: ${folder}${note}`,
      signature: always ? undefined : `run_on::${JSON.stringify([project, pc.id])}`,
      alwaysMeans: `Always allow commands for ${basename(project)} on ${pc.name}, in this chat.`,
    };
  } catch (error) {
    return { title, detail: `${command}\n\n${errMsg(error)}` };
  }
}

/** Shows where each run_on of a request really runs, and ties Always allow to that project and PC. */
export async function withRunTargets(
  approval: ProviderApprovalRequest,
  pcRuns: McpToolCall[],
  runs: RemoteRuns,
  appSessionId: string,
): Promise<ProviderApprovalRequest> {
  const { request, mcpTools = [] } = approval;
  const shown = await Promise.all(pcRuns.map(({ input }) => show(input, runs, appSessionId)));
  // One answer covers the whole bundle, which no grant may do.
  if (mcpTools.length !== 1) {
    const detail = [request.detail, ...shown.map((run) => run.detail)].join('\n\n');
    return { ...approval, request: { ...request, detail } };
  }
  const [{ signature, ...card }] = shown;
  const canAlwaysAllow = request.canAlwaysAllow && signature !== undefined;
  return { ...approval, signature, request: { ...request, ...card, canAlwaysAllow } };
}
