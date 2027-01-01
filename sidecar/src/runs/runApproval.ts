import { basename } from 'node:path';
import { errMsg } from '../errors.js';
import type { ProviderApprovalRequest } from '../providers/interactions.js';
import { isRunOnTool } from '../sessionsMcpPolicy.js';
import type { RemoteRuns } from './runClient.js';
import { runOnInput } from './runTools.js';

interface Shown {
  title: string;
  detail: string;
  /** Missing when the run can't be placed, so there is nothing to allow for good. */
  grant?: { signature: string; means: string };
}

async function show(
  input: unknown,
  runs: RemoteRuns,
  chatFolder: string | undefined,
): Promise<Shown> {
  const title = 'Run a command on another PC';
  const parsed = runOnInput.safeParse(input);
  if (!parsed.success) return { title, detail: JSON.stringify(input) };
  const { command, always } = parsed.data;
  try {
    const { folder, project, pc } = await runs.preferred.target(parsed.data, chatFolder);
    const detail = [
      command,
      '',
      `PC: ${pc.name}`,
      `Folder: ${folder}`,
      ...(always ? ['This project runs there from now on.'] : []),
    ].join('\n');
    const means = `Always allow commands for ${basename(project)} on ${pc.name}, in this chat.`;
    const signature = `run_on::${JSON.stringify([project, pc.id])}`;
    return { title: `Run on ${pc.name}`, detail, grant: { signature, means } };
  } catch (error) {
    return { title, detail: `${command}\n\n${errMsg(error)}` };
  }
}

/** Shows where each run_on of a request really runs, and ties Always allow to that project and PC. */
export async function withRunTargets(
  approval: ProviderApprovalRequest,
  runs: RemoteRuns,
  chatFolder: string | undefined,
): Promise<ProviderApprovalRequest> {
  const { request, mcpTools = [] } = approval;
  const asked = mcpTools.filter(isRunOnTool);
  const shown = await Promise.all(asked.map(({ input }) => show(input, runs, chatFolder)));
  // One answer covers the whole bundle, which no grant may do.
  if (mcpTools.length > 1) {
    const detail = [request.detail, ...shown.map((run) => `${run.title}\n${run.detail}`)];
    return { ...approval, request: { ...request, detail: detail.join('\n\n') } };
  }
  const [{ title, detail, grant }] = shown;
  return {
    ...approval,
    signature: grant?.signature,
    request: {
      ...request,
      title,
      detail,
      canAlwaysAllow: grant !== undefined,
      alwaysMeans: grant?.means,
    },
  };
}
