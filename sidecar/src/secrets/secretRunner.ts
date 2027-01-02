import { execFile, spawn } from 'node:child_process';
import { constants } from 'node:fs';
import { access, mkdtemp, readFile, realpath, rm, stat } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { z } from 'zod';

import { childEnv } from '../childEnv.js';
import { streamingInvocation } from '../CliInstaller.js';
import { executableCandidates } from '../Environment.js';
import { secretScrubber } from './scrub.js';

// Runs one command the user approved, with saved secrets in its environment or
// on its stdin. The agent is untrusted: it names the program and arguments, so
// there is no shell, the program must be one installed outside the folders the
// agent can write in, gh and git run only their own commands (not aliases or
// extensions), and the card warns about programs that run project code.

// Variables that change what a program loads, trusts or where it connects.
const RESERVED_NAMES = new Set([
  'PATH',
  'HOME',
  'SHELL',
  'USER',
  'LOGNAME',
  'PWD',
  'TMPDIR',
  'IFS',
  'ENV',
  'BASH_ENV',
  'ZDOTDIR',
  'PROMPT_COMMAND',
  'EDITOR',
  'VISUAL',
  'PAGER',
  'BROWSER',
  'NODE_OPTIONS',
  'NODE_PATH',
  'NODE_EXTRA_CA_CERTS',
  'NODE_TLS_REJECT_UNAUTHORIZED',
  'PYTHONPATH',
  'PYTHONHOME',
  'PYTHONSTARTUP',
  'RUBYOPT',
  'RUBYLIB',
  'PERL5OPT',
  'PERL5LIB',
  'JAVA_TOOL_OPTIONS',
  'GH_CONFIG_DIR',
  'SSL_CERT_FILE',
  'SSL_CERT_DIR',
  'CURL_CA_BUNDLE',
  'REQUESTS_CA_BUNDLE',
  'HTTP_PROXY',
  'HTTPS_PROXY',
  'ALL_PROXY',
  'NO_PROXY',
  'SSH_AUTH_SOCK',
]);
const RESERVED_PREFIXES = [
  'LD_',
  'DYLD_',
  'DROIDEX_',
  'BRIDGE_',
  'GIT_',
  'NPM_CONFIG_',
  'ELECTRON_',
  'XDG_',
];

export const secretName = z
  .string()
  .regex(/^[A-Z][A-Z0-9_]{1,63}$/, 'Use an environment variable name such as GH_TOKEN.')
  .refine(
    (name) =>
      !RESERVED_NAMES.has(name) && !RESERVED_PREFIXES.some((prefix) => name.startsWith(prefix)),
    'That name is reserved for the system. Pick another, such as GH_TOKEN.',
  );

const DEFAULT_TIMEOUT_SECONDS = 120;
const MAX_TIMEOUT_SECONDS = 600;
const OUTPUT_CAP_BYTES = 64 * 1024;

export const secretRunInput = {
  argv: z
    .array(
      z
        .string()
        .max(4096)
        .refine((arg) => !arg.includes('\0'), 'Arguments cannot contain NUL.'),
    )
    .min(1)
    .max(64)
    .refine((argv) => argv.join(' ').length <= 4096, 'Keep the command under 4096 characters.')
    .describe(
      'The program and its arguments, one item each, run without a shell: no pipes, $VARS, globs or &&.',
    ),
  secrets: z
    .array(secretName)
    .max(16)
    .describe('Saved secret names to set as environment variables of the same name.'),
  stdin: secretName
    .optional()
    .describe('One saved secret name to write to the command’s stdin, for commands that read it.'),
  cwd: z
    .string()
    .max(4096)
    .optional()
    .describe('Working folder inside this chat’s folder. Defaults to the chat’s folder.'),
  timeoutSeconds: z.number().int().min(1).max(MAX_TIMEOUT_SECONDS).optional(),
};

/** For agents outside DROIDEX, which have no chat folder: they name the folder in full. */
export const outsideRunInput = {
  ...secretRunInput,
  cwd: z
    .string()
    .max(4096)
    .refine((cwd) => path.isAbsolute(cwd), 'Give the full path of the folder.')
    .describe(
      'The full path of the folder to run in, usually the project you are working on. The user sees it on the card.',
    ),
};

export type SecretRunInput = z.infer<z.ZodObject<typeof secretRunInput>>;

/** A run that passed every check, as the card shows it and main registers it. */
export interface SecretRunPlan {
  argv: string[];
  resolvedPath: string;
  secrets: string[];
  stdin?: string;
  cwd: string;
  timeoutMs: number;
  warnings: string[];
  /** The program file as it was checked, so a file swapped in after approval never runs. */
  identity: string;
}

export interface SecretRunResult {
  exitCode: number | null;
  signal: string | null;
  stdout: string;
  stderr: string;
  truncated: boolean;
}

// Programs that run whatever they are given: a script, a command line, or
// another program they wrap.
const RUNS_ANY_CODE = new Set([
  'sh',
  'pwsh',
  'powershell',
  'cmd',
  'bash',
  'zsh',
  'fish',
  'dash',
  'ksh',
  'csh',
  'tcsh',
  'env',
  'xargs',
  'find',
  'awk',
  'sudo',
  'nice',
  'nohup',
  'timeout',
  'arch',
  'caffeinate',
  'xcrun',
  'ssh',
  'node',
  'tsx',
  'ruby',
  'perl',
  'php',
  'lua',
  'osascript',
  'deno',
  'java',
  'swift',
]);
// Programs that read settings and scripts from the project, which agents edit.
const RUNS_PROJECT_CODE = new Set([
  'git',
  'npm',
  'npx',
  'pnpm',
  'pnpx',
  'yarn',
  'bun',
  'bunx',
  'uv',
  'uvx',
  'pip',
  'pip3',
  'poetry',
  'make',
  'just',
  'cargo',
  'go',
  'gradle',
  'mvn',
  'bundle',
  'rake',
  'composer',
]);
// gh's own commands. Anything else is an alias or an extension, which agents
// can define, and which could run a login or any code with the secret.
const GH_COMMANDS = new Set([
  'accessibility',
  'agent-task',
  'alias',
  'api',
  'attestation',
  'auth',
  'browse',
  'cache',
  'codespace',
  'completion',
  'config',
  'gist',
  'gpg-key',
  'help',
  'issue',
  'label',
  'licenses',
  'org',
  'pr',
  'preview',
  'project',
  'release',
  'repo',
  'ruleset',
  'run',
  'search',
  'secret',
  'ssh-key',
  'status',
  'variable',
  'workflow',
]);
const LOGIN_REFUSAL =
  'DROIDEX does not run logins that save a token on this computer, where it could be read later. Pass the token to each command in an environment variable instead, for example GH_TOKEN for gh or NODE_AUTH_TOKEN for npm.';

export async function planSecretRun(
  input: SecretRunInput,
  sessionCwd: string,
  // Read by name: Windows spells it Path, and only process.env ignores case.
  env: { PATH?: string | undefined } = { PATH: process.env.PATH },
): Promise<SecretRunPlan> {
  const secrets = [...input.secrets];
  if (new Set(secrets).size !== secrets.length) throw new Error('Name each secret once.');
  if (input.stdin && secrets.includes(input.stdin))
    throw new Error(`${input.stdin} cannot be both an environment variable and stdin.`);
  if (!secrets.length && !input.stdin) throw new Error('Name at least one secret to use.');

  const root = await realpath(sessionCwd);
  const cwd = await realpath(path.resolve(root, input.cwd ?? '.'));
  if (!isInside(cwd, root)) throw new Error('cwd must be inside this chat’s folder.');

  const program = input.argv[0];
  const args = input.argv.slice(1);
  const resolvedPath = await resolveProgram(program, env.PATH ?? '');
  for (const folder of await writableFolders(root)) {
    if (isInside(resolvedPath, folder))
      throw new Error(
        `${resolvedPath} is in the project or a temporary folder, where agents can write. Use a program installed on this computer.`,
      );
  }
  const names = [program, resolvedPath].map(programName);
  if (names.some((name) => isLogin(name, args))) throw new Error(LOGIN_REFUSAL);
  await refuseUserCommands(names, resolvedPath, args);

  return {
    argv: [...input.argv],
    resolvedPath,
    secrets,
    ...(input.stdin ? { stdin: input.stdin } : {}),
    cwd,
    timeoutMs: (input.timeoutSeconds ?? DEFAULT_TIMEOUT_SECONDS) * 1000,
    warnings: warningsFor(names, resolvedPath),
    identity: await fileIdentity(resolvedPath),
  };
}

/** The name the checks below know a program by: on Windows, without the extension that runs it. */
function programName(file: string): string {
  const name = path.basename(file).toLowerCase();
  const hasExtension = process.platform === 'win32' && executableCandidates(name).includes(name);
  return hasExtension ? path.parse(name).name : name;
}

async function fileIdentity(file: string): Promise<string> {
  const { dev, ino, size, mtimeMs, ctimeMs } = await stat(file);
  return [dev, ino, size, mtimeMs, ctimeMs].join(':');
}

function warningsFor(names: string[], resolvedPath: string): string[] {
  const warnings: string[] = [];
  if (names.some((name) => RUNS_ANY_CODE.has(name) || name.startsWith('python')))
    warnings.push('This program can run any code with the secret.');
  else if (names.some((name) => RUNS_PROJECT_CODE.has(name)))
    warnings.push(
      'This program reads settings and scripts from the project, which agents can edit, so it can run their code with the secret.',
    );
  if (isInside(resolvedPath, homedir()))
    warnings.push('This program is installed in your home folder, where agents can also write.');
  return warnings;
}

/**
 * gh and git expand aliases and run extensions that agents can define, which
 * could hide a login or any code behind a familiar name. Only their own
 * commands run with secrets, named first so no option can redefine them.
 */
async function refuseUserCommands(names: string[], resolvedPath: string, args: string[]) {
  const tool = names.find((name) => name === 'gh' || name === 'git');
  if (!tool || args.every((arg) => arg.startsWith('-'))) return;
  const own = tool === 'gh' ? GH_COMMANDS : await gitCommands(resolvedPath);
  if (!own.has(args[0]))
    throw new Error(
      `Start with one of ${tool}'s own commands, such as "${tool} ${tool === 'gh' ? 'pr' : 'push'}". Aliases, extensions and options before the command do not run with secrets.`,
    );
}

const execFileAsync = promisify(execFile);

async function gitCommands(git: string): Promise<Set<string>> {
  // Run outside any repository, so no project config is read.
  const { stdout } = await execFileAsync(git, ['--list-cmds=builtins'], {
    cwd: tmpdir(),
    env: childEnv(),
  });
  return new Set(stdout.split(/\r?\n/).filter(Boolean));
}

export async function runSecretCommand(
  plan: SecretRunPlan,
  values: Record<string, string>,
  signal: AbortSignal,
  baseEnv: Record<string, string> = childEnv(),
): Promise<SecretRunResult> {
  const used = [...plan.secrets, ...(plan.stdin ? [plan.stdin] : [])];
  const missing = used.find((name) => !(name in values));
  if (missing) throw new Error(`The desktop app did not provide ${missing}.`);
  const scrubber = secretScrubber(Object.fromEntries(used.map((name) => [name, values[name]])));
  const env = { ...baseEnv };
  for (const name of plan.secrets) env[name] = values[name];
  // Fewer ways for project files to run code: git hooks and fsmonitor, and
  // npm install scripts. The card still warns, since these are not all of them.
  env.GIT_CONFIG_COUNT = '2';
  env.GIT_CONFIG_KEY_0 = 'core.hooksPath';
  env.GIT_CONFIG_VALUE_0 = '/dev/null';
  env.GIT_CONFIG_KEY_1 = 'core.fsmonitor';
  env.GIT_CONFIG_VALUE_1 = 'false';
  env.npm_config_ignore_scripts = 'true';
  // gh reads its config from a folder agents can write, where a setting such
  // as http_unix_socket would send the token somewhere else. Each run gets an
  // empty one; gh then authenticates with the token it was given.
  const ghConfig = await mkdtemp(path.join(tmpdir(), 'droidex-gh-'));
  env.GH_CONFIG_DIR = ghConfig;
  try {
    // A folder swapped for a link while the card waited would move the run outside the chat.
    if ((await realpath(plan.cwd).catch(() => '')) !== plan.cwd)
      throw new Error(`${plan.cwd} changed after it was approved, so the command did not run.`);
    // The program is checked last: nothing else awaits between this check and the spawn.
    if ((await fileIdentity(plan.resolvedPath).catch(() => '')) !== plan.identity)
      throw new Error(`${plan.resolvedPath} changed after it was approved, so it did not run.`);
    if (signal.aborted) throw abortError(signal);
    return await spawnScrubbed(plan, values, env, scrubber, signal);
  } finally {
    await rm(ghConfig, { recursive: true, force: true });
  }
}

function spawnScrubbed(
  plan: SecretRunPlan,
  values: Record<string, string>,
  env: Record<string, string>,
  scrubber: ReturnType<typeof secretScrubber>,
  signal: AbortSignal,
): Promise<SecretRunResult> {
  return new Promise((resolve, reject) => {
    const invocation = streamingInvocation({
      command: plan.resolvedPath,
      args: plan.argv.slice(1),
    });
    const child = spawn(invocation.command, invocation.args, {
      cwd: plan.cwd,
      env,
      shell: false,
      // Windows has no process groups: it would only open a console window.
      detached: process.platform !== 'win32',
      windowsHide: true,
      windowsVerbatimArguments: invocation.windowsVerbatimArguments,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    // Keep the longest spelling past the cap, so a secret straddling it is
    // still whole when the output is scrubbed.
    const keep = OUTPUT_CAP_BYTES + scrubber.longest;
    const stdout = capture(keep);
    const stderr = capture(keep);
    child.stdout.on('data', stdout.add);
    child.stderr.on('data', stderr.add);
    // A program that exits without reading its stdin closes the pipe first.
    child.stdin.on('error', () => undefined);
    child.stdin.end(plan.stdin ? values[plan.stdin] : undefined);

    let ended: 'timeout' | 'aborted' | undefined;
    // A child that left the group (setsid, a daemon) can hold the pipes open
    // after the program exits; once it exits, what is already written gets a
    // moment to arrive, then the run stops waiting for it.
    const dropOutput = () => {
      setTimeout(() => {
        child.stdout.destroy();
        child.stderr.destroy();
      }, 250).unref();
    };
    const stop = (why: 'timeout' | 'aborted') => {
      ended ??= why;
      killGroup();
      if (child.exitCode !== null || child.signalCode !== null) dropOutput();
    };
    child.on('exit', dropOutput);
    const killGroup = () => {
      if (child.pid === undefined) return;
      if (process.platform === 'win32') {
        // Once it exited, another process can have its pid.
        if (child.exitCode !== null || child.signalCode !== null) return;
        // The tree goes first: it is found through its parent.
        execFile('taskkill', ['/T', '/F', '/PID', String(child.pid)], () => child.kill());
        return;
      }
      try {
        process.kill(-child.pid, 'SIGKILL');
      } catch {
        // The group already exited.
      }
    };
    const onAbort = () => {
      stop('aborted');
    };
    const timer = setTimeout(() => {
      stop('timeout');
    }, plan.timeoutMs);
    signal.addEventListener('abort', onAbort, { once: true });

    const finish = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
    };
    child.on('error', (error) => {
      finish();
      reject(error);
    });
    child.on('close', (code, exitSignal) => {
      finish();
      // The program may have left children of its own in the group.
      killGroup();
      if (ended === 'aborted') {
        reject(abortError(signal));
        return;
      }
      const out = stdout.text(scrubber);
      const err = stderr.text(scrubber);
      const timedOut =
        ended === 'timeout' ? `\n[stopped after ${String(plan.timeoutMs / 1000)} s]` : '';
      resolve({
        exitCode: code,
        signal: exitSignal,
        stdout: out.text,
        stderr: err.text + timedOut,
        truncated: out.truncated || err.truncated,
      });
    });
  });
}

function capture(keep: number) {
  const chunks: Buffer[] = [];
  let size = 0;
  let truncated = false;
  return {
    add: (chunk: Buffer) => {
      if (size >= keep) {
        truncated = true;
        return;
      }
      const part = chunk.subarray(0, keep - size);
      if (part.length < chunk.length) truncated = true;
      chunks.push(part);
      size += part.length;
    },
    text(scrubber: ReturnType<typeof secretScrubber>) {
      // Bounded after scrubbing too, since a replacement can be longer than what it hides.
      const scrubbed = scrubber.scrub(Buffer.concat(chunks).toString('utf8'));
      if (!truncated && Buffer.byteLength(scrubbed) <= OUTPUT_CAP_BYTES)
        return { text: scrubbed, truncated };
      const bounded = Buffer.from(truncated ? scrubber.trimPartialTail(scrubbed) : scrubbed);
      return { text: bounded.subarray(0, OUTPUT_CAP_BYTES).toString('utf8'), truncated: true };
    },
  };
}

async function resolveProgram(program: string, searchPath: string): Promise<string> {
  if (program.includes('/') || program.includes(path.sep)) {
    if (!path.isAbsolute(program))
      throw new Error(
        'argv[0] must be a program name found on PATH or an absolute path, not a relative path.',
      );
    const found = await firstExecutable(program);
    if (!found) throw new Error(`${program} is not a program.`);
    return found;
  }
  // A relative PATH entry would resolve inside the chat's folder.
  for (const folder of searchPath.split(path.delimiter).filter((entry) => path.isAbsolute(entry))) {
    const found = await firstExecutable(path.join(folder, program));
    if (found) return found;
  }
  throw new Error(`${program} was not found on PATH.`);
}

async function firstExecutable(file: string): Promise<string | undefined> {
  for (const candidate of executableCandidates(file))
    if (await isExecutableFile(candidate)) return await realpath(candidate);
  return undefined;
}

async function isExecutableFile(file: string): Promise<boolean> {
  try {
    await access(file, constants.X_OK);
    return (await stat(file)).isFile();
  } catch {
    return false;
  }
}

/**
 * The chat's folder and the repository it belongs to; for a git worktree, the
 * main checkout too, which usually contains it and which agents can also edit.
 */
async function writableFolders(root: string): Promise<string[]> {
  const temporary = [tmpdir(), '/tmp', '/var/tmp'].map((dir) => realpath(dir).catch(() => dir));
  const folders = [root, ...(await Promise.all(temporary))];
  for (let dir = root; ; dir = path.dirname(dir)) {
    const dotGit = path.join(dir, '.git');
    const info = await stat(dotGit).catch(() => undefined);
    if (info) {
      folders.push(dir);
      const gitdir = info.isFile()
        ? /^gitdir:\s*(.+)$/m.exec(await readFile(dotGit, 'utf8'))?.[1]
        : undefined;
      const main = gitdir && mainCheckout(path.resolve(dir, gitdir.trim()));
      if (main) folders.push(await realpath(main));
      // Keep walking: an agent can plant a .git to hide the repository above.
    }
    if (path.dirname(dir) === dir) return folders;
  }
}

/** The checkout a worktree's git folder belongs to. */
export function mainCheckout(gitdir: string): string | undefined {
  return /^(.*)[\\/]\.git[\\/]worktrees[\\/][^\\/]+$/.exec(gitdir)?.[1];
}

function isInside(target: string, folder: string): boolean {
  const relative = path.relative(folder, target);
  return relative === '' || (relative.split(path.sep)[0] !== '..' && !path.isAbsolute(relative));
}

// A login matches when every word of one of its commands is among the arguments.
const LOGINS = new Map([
  [
    'gh',
    [
      ['auth', 'login'],
      ['auth', 'refresh'],
    ],
  ],
  ['npm', [['login'], ['adduser'], ['add-user']]],
  ['docker', [['login']]],
  ['podman', [['login']]],
  ['vercel', [['login']]],
  ['wrangler', [['login']]],
  ['netlify', [['login']]],
  ['firebase', [['login']]],
  ['heroku', [['login']]],
  ['az', [['login']]],
  ['aws', [['configure']]],
  ['gcloud', [['auth', 'login']]],
  [
    'git',
    [
      ['credential', 'approve'],
      ['credential', 'store'],
    ],
  ],
]);

function isLogin(program: string, args: string[]): boolean {
  if (LOGINS.get(program)?.some((words) => words.every((word) => args.includes(word)))) return true;
  return (
    program === 'git' &&
    args.includes('config') &&
    args.includes('--global') &&
    args.some((arg) => arg.toLowerCase().startsWith('credential'))
  );
}

function abortError(signal: AbortSignal): Error {
  return signal.reason instanceof Error ? signal.reason : new Error('The run was cancelled.');
}
