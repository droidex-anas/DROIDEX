import { join } from 'node:path';
import { z } from 'zod';
import { droidexUserDataDir } from '../droidexPaths.js';
import { sessionTool } from '../mcpToolUtils.js';
import { RUN_ASK_ID, type ReportBack } from '../sidebar/reportBack.js';
import { RemoteRuns, type RemoteRunReport } from './runClient.js';
import { MAX_COMMAND_CHARS, type LinkedPcs } from './runLink.js';

const RUN_ON_DESCRIPTION =
  "Run one command on another of the user's PCs, in a copy of this project as it is now, unsaved work included. Use it for tests, builds, installs, and other heavy work. Send the plain command itself without local shell wrappers or prefixes from this machine, since they may not exist on the other PC. The copy has the project's files but no Git history or branches, so choose commands that don't compare with a branch, for example the full tests. Packages from the project's npm, pnpm, Yarn and Bun lock files are already installed there before the command, so don't install them again. Private files that Git doesn't track (.env, keys, sign-ins) are never sent. The result names them: tell the user which ones stayed. Run it on the project as it is, without making a copy that leaves them out; only a command that needs one of them may fail there.";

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
    .optional()
    .describe("A PC name from pc_list. Default: this project's saved PC, or the only linked PC."),
  folder: z
    .string()
    .min(1)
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

/** The chat's row shows the first line, so what may be cut there comes last. */
function resultText(report: RemoteRunReport): string {
  const { command, exitCode, error, notSent, notSentCount, installErrors = [], tail } = report;
  const how = {
    finished: `Exited ${String(exitCode ?? 'without a code')}`,
    failed: 'Failed',
    stopped: 'Stopped',
  }[report.status];
  const ended = `${how} after ${(report.durationMs / 1000).toFixed(1)}s`;
  const stayed =
    notSentCount &&
    `${String(notSentCount)} private file${notSentCount === 1 ? '' : 's'} stayed here`;
  return [
    [ended, stayed, command].filter(Boolean).join(' · '),
    error && `Error: ${error}`,
    notSent && `Kept on this PC, not sent: ${notSent}`,
    ...installErrors.map(({ dir, error }) => `Install warning (${dir}): ${error}`),
    `Full output${report.outputTruncated ? ', cut short' : ''}: ${report.outputFile}`,
    tail && `Output tail:\n${tail}`,
  ]
    .filter(Boolean)
    .join('\n');
}

/** The engine's runs on linked PCs. A result no tool call waits for wakes its chat. */
export function createRemoteRuns(
  pcs: LinkedPcs | undefined,
  reports: ReportBack,
  folderOf: (appSessionId: string) => string | null,
): RemoteRuns | undefined {
  if (!pcs) return undefined;
  return new RemoteRuns({
    pcs,
    dataDir: join(droidexUserDataDir(), 'remote-runs'),
    folderOf,
    onResult: (appSessionId, report) =>
      reports.answered(appSessionId, {
        source: `${RUN_ASK_ID}${report.pc}`,
        ask: `${RUN_ASK_ID}${report.runId}`,
        outcome: report.status,
        text: resultText(report),
        // Whoever stopped it knows already, so this starts no new turn.
        quiet: report.status === 'stopped',
      }),
  });
}

export const runTools = (appSessionId: () => string, runs: RemoteRuns) => [
  sessionTool('run_on', RUN_ON_DESCRIPTION, runOnInput, (input, signal) =>
    runs.start(appSessionId(), input, signal),
  ),
  sessionTool(
    'run_stop',
    'Stop a command that run_on left running on another PC, with everything it started there. Only for runs this chat started.',
    z.object({ runId: z.string().min(1).describe('The runId that run_on returned.') }),
    ({ runId }) => runs.stopRun(appSessionId(), runId),
  ),
  sessionTool('pc_list', PC_LIST_DESCRIPTION, z.object({}), async () => ({
    pcs: await runs.pcs.list(),
  })),
];
