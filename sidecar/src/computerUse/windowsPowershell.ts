import { execFile, type ExecFileException } from 'node:child_process';
import { win32 } from 'node:path';
import { promisify } from 'node:util';
import { childEnv } from '../childEnv.js';
import { AgentDesktopError, responseSchema } from './agentDesktop.js';

const execFileAsync = promisify(execFile);
const CALL_TIMEOUT_MS = 60_000;
const MAX_OUTPUT_BYTES = 32 * 1024 * 1024;

/** The PowerShell every Windows has. Its full path keeps a look-alike on PATH out. */
export const WINDOWS_POWERSHELL = win32.join(
  process.env.SystemRoot ?? 'C:\\Windows',
  'System32\\WindowsPowerShell\\v1.0\\powershell.exe',
);

/**
 * Runs one of DROIDEX's own fixed scripts. A request holds what apps, web pages
 * and models wrote, so it only ever goes in as JSON on stdin, never into the
 * script or the arguments.
 */
export type PowershellProgram = string | readonly [string, ...string[]];

export async function runPowershell(
  program: PowershellProgram,
  script: string,
  request: Record<string, unknown> = {},
): Promise<unknown> {
  const [file, ...prefix] = typeof program === 'string' ? [program] : program;
  const encoded = Buffer.from(script, 'utf16le').toString('base64');
  const running = execFileAsync(
    file,
    [
      ...prefix,
      '-NoProfile',
      '-NonInteractive',
      '-ExecutionPolicy',
      'Bypass',
      '-EncodedCommand',
      encoded,
    ],
    {
      env: childEnv(),
      timeout: CALL_TIMEOUT_MS,
      maxBuffer: MAX_OUTPUT_BYTES,
      windowsHide: true,
    },
  );
  // A program that ends before it reads its input already fails the call below.
  running.child.stdin?.on('error', () => undefined);
  running.child.stdin?.end(asciiJson(request));
  const { stdout } = await running.catch((error: unknown) => {
    // Its own message would repeat the whole encoded script.
    const { killed } = error as ExecFileException;
    throw new AgentDesktopError(
      'POWERSHELL_FAILED',
      killed ? 'Windows did not answer in time.' : 'Windows PowerShell could not run.',
    );
  });
  const response = responseSchema.safeParse(parsed(stdout));
  if (!response.success)
    throw new AgentDesktopError('BAD_ANSWER', 'Windows PowerShell gave no readable answer.');
  if (response.data.ok) return response.data.data;
  throw new AgentDesktopError(response.data.error.code, response.data.error.message);
}

function parsed(json: string): unknown {
  try {
    return JSON.parse(json);
  } catch {
    return undefined;
  }
}

/** Windows PowerShell reads stdin in the computer's old code page, so only ASCII arrives intact. */
function asciiJson(value: unknown): string {
  return JSON.stringify(value).replace(
    /[\u007f-\uffff]/g,
    (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`,
  );
}
