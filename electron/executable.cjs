const { execFile } = require('node:child_process');
const { childEnv } = require('./childEnv.cjs');
const fs = require('node:fs');
const path = require('node:path');

const DEFAULT_TIMEOUT = 15000;
const MAX_BUFFER = 16 * 1024 * 1024;

function runFile(file, args, { cwd, timeout = DEFAULT_TIMEOUT } = {}) {
  return new Promise((resolve) => {
    execFile(
      file,
      args,
      { ...(cwd ? { cwd } : {}), timeout, maxBuffer: MAX_BUFFER, env: childEnv() },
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
  const access =
    options.access || ((candidate) => fs.promises.access(candidate, fs.constants.X_OK));
  const execute = options.runFile || runFile;
  const executableNames = [binaryName];
  if (platform === 'win32' && !path.extname(binaryName)) {
    executableNames.push(
      ...String(env.PATHEXT || '.COM;.EXE;.BAT;.CMD')
        .split(';')
        .filter(Boolean)
        .map((extension) => extension.toLowerCase())
        .filter((extension) => extension !== '.bat' && extension !== '.cmd')
        .map((extension) => `${binaryName}${extension}`),
    );
  }
  const pathCandidates = String(env.PATH || '')
    .split(platform === 'win32' ? ';' : path.delimiter)
    .filter(Boolean)
    .flatMap((directory) => executableNames.map((name) => path.join(directory, name)));
  const candidates = [...new Set([...pathCandidates, ...commonPaths])];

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

  if (platform === 'win32') {
    const lookup = await execute('where.exe', [binaryName], { timeout: 5_000 });
    if (lookup.code !== 0) return null;
    for (const shellCandidate of lookup.stdout
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) =>
        platform === 'win32' ? path.win32.isAbsolute(line) : path.isAbsolute(line),
      )) {
      const valid = await validate(shellCandidate);
      if (valid) return valid;
    }
    return null;
  }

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

module.exports = { resolveExecutable, runFile };
