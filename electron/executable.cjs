const { execFile } = require('node:child_process');
const { childEnv } = require('./childEnv.cjs');
const fs = require('node:fs');
const path = require('node:path');

const DEFAULT_TIMEOUT = 15000;
const MAX_BUFFER = 16 * 1024 * 1024;

// cmd.exe can read these as syntax or expand them, so an argument holding one
// could run another command.
const CMD_SYNTAX = /["%&|<>^\r\n]/;

/** What to spawn for a tool. Node cannot start a Windows batch file itself, so cmd.exe does. */
function spawnCommand(file, args, platform = process.platform) {
  if (platform !== 'win32' || !/\.(?:cmd|bat)$/i.test(file)) return { file, args };
  if ([file, ...args].some((part) => CMD_SYNTAX.test(part))) {
    throw new Error(`${path.win32.basename(file)} cannot be given these characters: " % & | < > ^`);
  }
  // Without `call`, cmd.exe strips the quotes around a path that has spaces.
  return {
    file: process.env.ComSpec || 'cmd.exe',
    args: ['/d', '/c', 'call', file, ...args],
  };
}

function runFile(file, args, { cwd, timeout = DEFAULT_TIMEOUT } = {}) {
  return new Promise((resolve) => {
    let command;
    try {
      command = spawnCommand(file, args);
    } catch (error) {
      resolve({ code: 1, stdout: '', stderr: error.message, spawnFailed: false });
      return;
    }
    execFile(
      command.file,
      command.args,
      {
        ...(cwd ? { cwd } : {}),
        timeout,
        maxBuffer: MAX_BUFFER,
        env: childEnv(),
        windowsHide: true,
      },
      (err, stdout, stderr) => {
        resolve({
          code: err ? (typeof err.code === 'number' ? err.code : 1) : 0,
          stdout: String(stdout || ''),
          stderr: String(stderr || ''),
          spawnFailed: !!err && err.code === 'ENOENT',
        });
      },
    );
  });
}

async function resolveExecutable({ binaryName, commonPaths }, options = {}) {
  const env = options.env || process.env;
  const platform = options.platform || process.platform;
  const isWindows = platform === 'win32';
  const hostPath = isWindows ? path.win32 : path;
  const access =
    options.access ||
    ((candidate) =>
      fs.promises.access(candidate, isWindows ? fs.constants.F_OK : fs.constants.X_OK));
  const execute = options.runFile || runFile;
  const pathValue = isWindows
    ? (Object.entries(env).find(([key]) => key.toUpperCase() === 'PATH')?.[1] ?? '')
    : env.PATH || '';
  const pathExtValue = isWindows
    ? (Object.entries(env).find(([key]) => key.toUpperCase() === 'PATHEXT')?.[1] ?? '')
    : env.PATHEXT || '';
  const pathCandidates = String(pathValue)
    .split(hostPath.delimiter)
    .filter(Boolean)
    .map((directory) => hostPath.join(directory, binaryName));
  const extensions = (pathExtValue || '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean);
  const candidates = new Set(
    [...pathCandidates, ...commonPaths].flatMap((candidate) =>
      isWindows && !hostPath.extname(candidate)
        ? extensions.map((extension) => `${candidate}${extension}`)
        : candidate,
    ),
  );

  const validate = async (candidate) => {
    try {
      await access(candidate);
      const version = await execute(candidate, ['--version'], { timeout: 5_000 });
      return version.code === 0 ? candidate : null;
    } catch {
      return null;
    }
  };

  for (const candidate of candidates) {
    const valid = await validate(candidate);
    if (valid) return valid;
  }

  if (isWindows) return null;
  const shell = String(env.SHELL || '').trim() || (platform === 'darwin' ? '/bin/zsh' : '');
  if (!shell) return null;
  const lookup = await execute(shell, ['-lc', `command -v ${binaryName}`], { timeout: 5_000 });
  if (lookup.code !== 0) return null;
  const shellCandidate = lookup.stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => path.isAbsolute(line));
  if (!shellCandidate) return null;
  return validate(shellCandidate);
}

module.exports = { resolveExecutable, runFile, spawnCommand };
