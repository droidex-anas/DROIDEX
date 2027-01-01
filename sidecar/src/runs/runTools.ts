import { join } from 'node:path';
import { z } from 'zod';
import { droidexUserDataDir } from '../droidexPaths.js';
import { sessionTool } from '../mcpToolUtils.js';
import { RUN_ASK_ID, type ReportBack } from '../sidebar/reportBack.js';
import { RemoteRuns, type RemoteRunReport } from './runClient.js';
import { MAX_COMMAND_CHARS, type LinkedPcs } from './runLink.js';

const RUN_ON_DESCRIPTION =
  "Run one command on another of the user's PCs, in a copy of this project as it is now, unsaved work included. Use it for tests, builds, installs, and other heavy work. Send the plain command itself without local shell wrappers or prefixes from this machine, since they may not exist on the other PC.";

const PC_LIST_DESCRIPTION =
  "List the user's linked PCs, whether each one answers, its kind, free memory and CPU. A load average near cpuCount means it is busy, and a Mac can have more memory to spare than it reports. Call this before run_on when you need to choose a PC.";

export const runOnInput = z.object({
  command: z
    .string()
    .min(1)
    .max(MAX_COMMAND_CHARS)
    .describe(
      'The plain command to run on the other PC, without local machine wrappers or command prefixes.',
    ),
  pc: z
    .string()
    .min(1)
    .max(200)
    .optional()
    .describe("A PC name from pc_list. Default: this project's saved PC, or the only linked PC."),
  folder: z
    .string()
    .min(1)
    .max(1_024)
    .optional()
    .describe("Project folder to snapshot. Default: this chat's folder."),
  always: z
    .boolean()
    .optional()
    .describe('True when the user wants this project to run on this PC from now on.'),
});

/** Guidance line added when this project has a saved PC for remote runs. */
export const runGuideLine = (pcName: string): string =>
  `This project's tests run on the user's ${pcName}. Run tests, builds and other heavy commands with run_on, not in the shell here.`;

function resultText(report: RemoteRunReport): string {
  const { pc, command, exitCode, error, hint, installErrors = [], tail } = report;
  const how = {
    finished: `exited ${String(exitCode ?? 'without a code')}`,
    failed: 'failed',
    stopped: 'was stopped',
  }[report.status];
  return [
    `Command on ${pc} ${how} after ${(report.durationMs / 1000).toFixed(1)}s: ${command}`,
    error && `Error: ${error}`,
    hint && `Note: ${hint}`,
    ...installErrors.map(({ dir, error }) => `Install warning (${dir}): ${error}`),
    `Full output${report.outputTruncated ? ', cut short' : ''}: ${report.outputFile}`,
    tail && `Output tail:\n${tail}`,
  ]
    .filter(Boolean)
    .join('\n');
}

/** The engine's runs on linked PCs. A result no tool call waits for wakes its chat. */
export function createSessionRemoteRuns(
  pcs: LinkedPcs | undefined,
  reports: ReportBack,
): RemoteRuns | undefined {
  if (!pcs) return undefined;
  return new RemoteRuns({
    pcs,
    dataDir: join(droidexUserDataDir(), 'remote-runs'),
    hasResult: (appSessionId, runId) =>
      reports.isWaiting({ ask: `${RUN_ASK_ID}${runId}` }, appSessionId),
    onResult: (appSessionId, report) =>
      reports.answered(appSessionId, {
        source: `${RUN_ASK_ID}${report.pc}`,
        ask: `${RUN_ASK_ID}${report.runId}`,
        outcome: report.status,
        text: resultText(report),
      }),
  });
}

export function runTools(
  appSessionId: () => string,
  runs: RemoteRuns,
  folderFor: (sessionId: string) => string | undefined,
) {
  return [
    sessionTool('run_on', RUN_ON_DESCRIPTION, runOnInput, (input, signal) => {
      const id = appSessionId();
      return runs.start(id, input, folderFor(id), signal);
    }),
    sessionTool('pc_list', PC_LIST_DESCRIPTION, z.object({}), () => runs.listPcs()),
  ];
}
