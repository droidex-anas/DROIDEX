const { execFile } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { defaultShell } = require('./terminal.cjs');

function mergeLoginPath(stdout, startMarker, endMarker, currentPath = '') {
  const start = stdout.indexOf(startMarker);
  if (start === -1) return null;
  const pathStart = start + startMarker.length;
  const end = stdout.indexOf(endMarker, pathStart);
  if (end === -1) return null;

  const loginPath = stdout.slice(pathStart, end);
  return [...new Set(`${loginPath}:${currentPath}`.split(':').filter(Boolean))].join(':');
}

// Puts the login shell's PATH first, so an app opened from the Dock finds what
// Terminal finds. A shell that fails or takes over five seconds leaves PATH alone.
function loadLoginPath() {
  if (process.platform !== 'darwin' && process.platform !== 'linux') return Promise.resolve();
  const marker = randomUUID();
  const startMarker = `${marker}:start:`;
  const endMarker = `${marker}:end:`;
  const command = `printf '%s%s%s' '${startMarker}' "$PATH" '${endMarker}'`;
  return new Promise((resolve) => {
    const shell = execFile(
      defaultShell().file,
      ['-ilc', command],
      { timeout: 5_000, killSignal: 'SIGKILL' },
      // The markers say whether PATH was printed, whatever an rc file did to the exit code.
      (_error, stdout) => {
        const loginPath = mergeLoginPath(stdout, startMarker, endMarker, process.env.PATH);
        if (loginPath !== null) process.env.PATH = loginPath;
        resolve();
      },
    );
    shell.stdin?.end();
  });
}

module.exports = { loadLoginPath, mergeLoginPath };
