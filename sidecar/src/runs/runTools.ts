import { join } from 'node:path';
import { z } from 'zod';
import { sessionTool } from '../mcpToolUtils.js';
import { RUN_ASK_ID } from '../sidebar/reportBack.js';
import { RemoteRuns, type RemoteRunReport } from './runClient.js';
import { MAX_COMMAND_CHARS, type LinkedPcs } from './runLink.js';

const RUN_ON_DESCRIPTION =
  "Run one command on another of the user's PCs, in a copy of this project as it is now, unsaved work included. Use it for tests, builds, installs, and other heavy work. Send the plain command itself without local shell wrappers or prefixes from this machine, since they may not exist on the other PC.";

const PC_LIST_DESCRIPTION =
  "List the user's linked PCs, whether each one answers, its kind, and its free memory and CPU. Call this before run_on when you need to choose a PC.";

const runOnInput = z.object({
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

/** Formats a completed >45s remote run report for ReportBack delivery into the asking chat. */
export function formatRunReport(report: RemoteRunReport): string {
  const secs = (report.durationMs / 1000).toFixed(1);
  let head = `Command on ${report.pcName} exited ${String(report.exitCode ?? 'unknown')} in ${secs}s: ${report.command}`;
  if (report.status === 'failed')
    head = `Command on ${report.pcName} failed after ${secs}s: ${report.command}`;
  else if (report.status === 'stopped')
    head = `Command on ${report.pcName} stopped after ${secs}s: ${report.command}`;
  return [
    head,
    report.error && `Error: ${report.error}`,
    report.hint && `Note: ${report.hint}`,
    ...(report.installErrors?.map((e) => `Install warning (${e.dir}): ${e.error}`) ?? []),
    `Full output: ${report.outputFile}`,
    report.tail && `Output tail:\n${report.tail}`,
  ]
    .filter(Boolean)
    .join('\n');
}

export type { RemoteRuns } from './runClient.js';

export function createSessionRemoteRuns(
  pcs: LinkedPcs | undefined,
  userDataDir: string,
  onAnswered: (
    appSessionId: string,
    answer: {
      source: string;
      ask: string;
      outcome: 'finished' | 'failed' | 'stopped';
      text: string;
    },
  ) => void,
): RemoteRuns | undefined {
  if (!pcs) return undefined;
  return new RemoteRuns({
    pcs,
    dataDir: join(userDataDir, 'remote-runs'),
    onResult: (report) => {
      const safeName = report.pcName.replace(/[)\r\n]/g, '').trim() || 'Remote run';
      onAnswered(report.appSessionId, {
        source: `${RUN_ASK_ID}${safeName}`,
        ask: `${RUN_ASK_ID}${report.runId}`,
        outcome: report.status,
        text: formatRunReport(report),
      });
    },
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
