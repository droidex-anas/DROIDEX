// Starts the worker with the PC: a systemd user service on Linux, a LaunchAgent on a Mac.
import { execFile } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { homedir, userInfo } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { nonEmptyEnv } from './droidexPaths.js';
import { errMsg } from './errors.js';

interface WorkerService {
  isOn: () => boolean;
  /** Registers it for the next start of the PC. Returns what the user should know. */
  enable: (workerFile: string) => Promise<string | undefined>;
  start: () => Promise<void>;
  /** Stops and forgets it, if there is one. */
  remove: () => Promise<void>;
}

const SERVICE_ENV = 'DROIDEX_WORKER_SERVICE';
/** Whether the PC started this process, so nobody sees what it says. */
export const isService = process.env[SERVICE_ENV] === '1';

const run = promisify(execFile);
// npx puts folders of its own on PATH, and fnm's is a temporary link to the one of this Node.
const pathFolders = (process.env.PATH ?? '')
  .split(delimiter)
  .filter((folder) => !/node_modules\/(\.bin|.*\/node-gyp-bin)$/.test(folder))
  .map((folder) => (folder.includes('fnm_multishells') ? dirname(process.execPath) : folder));
const { DROIDEX_USER_DATA_DIR = '', DROIDEX_REMOTE_RELAY_URL = '' } = process.env;
const environment = () =>
  Object.entries({
    // The commands of a project need the user's own PATH.
    PATH: pathFolders.join(delimiter),
    // The service starts in another folder.
    DROIDEX_USER_DATA_DIR: DROIDEX_USER_DATA_DIR.trim() && resolve(DROIDEX_USER_DATA_DIR),
    DROIDEX_REMOTE_RELAY_URL,
    [SERVICE_ENV]: '1',
  }).filter(([, value]) => value);

/**
 * This Node as PATH names it, since Homebrew and others delete the versioned folder of
 * `execPath` with the next update.
 */
const nodePath = () =>
  pathFolders
    .map((folder) => resolve(folder, 'node'))
    .find((file) => existsSync(file) && realpathSync(file) === process.execPath) ??
  process.execPath;

async function save(file: string, text: string): Promise<void> {
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, text);
}

function systemd(): WorkerService {
  const name = 'droidex-worker.service';
  const file = join(
    nonEmptyEnv(process.env.XDG_CONFIG_HOME, join(homedir(), '.config')),
    'systemd/user',
    name,
  );
  const systemctl = (...args: string[]) => run('systemctl', ['--user', ...args]);
  const quoted = (text: string) => `"${text.replace(/[\\"]/g, '\\$&').replaceAll('%', '%%')}"`;
  return {
    isOn: () => existsSync(file),
    async enable(workerFile) {
      const command = [nodePath(), workerFile, 'serve']
        .map((part) => quoted(part).replaceAll('$', '$$$$'))
        .join(' ');
      // `mixed` lets the worker end its commands itself and save how they ended.
      await save(
        file,
        `[Unit]
Description=DROIDEX worker

[Service]
ExecStart=${command}
${environment()
  .map(([key, value]) => `Environment=${quoted(`${key}=${value}`)}`)
  .join('\n')}
Restart=on-failure
RestartSec=5
KillMode=mixed

[Install]
WantedBy=default.target
`,
      );
      await systemctl('daemon-reload');
      await systemctl('enable', name);
      // Without this, Linux ends it when the user logs out, and starts it only at the next login.
      return run('loginctl', ['enable-linger']).then(
        () => undefined,
        () =>
          `This PC refused to keep it running while you are logged out. To allow that: sudo loginctl enable-linger ${userInfo().username}`,
      );
    },
    start: async () => void (await systemctl('restart', name)),
    async remove() {
      if (!existsSync(file)) return;
      const problem = await systemctl('disable', '--now', name).then(
        () => null,
        (error: unknown) => errMsg(error),
      );
      await rm(file);
      await systemctl('daemon-reload').catch(() => undefined);
      // Without systemd nothing runs.
      if (problem === null || problem === 'spawn systemctl ENOENT') return;
      throw new Error(
        `It no longer starts with this PC, but may still run and do what your computers ask. To stop it: systemctl --user stop ${name}, or restart this PC. Then repeat this command.\n${problem}`,
      );
    },
  };
}

function launchAgent(): WorkerService {
  const label = 'app.droidex.worker';
  const file = join(homedir(), 'Library/LaunchAgents', `${label}.plist`);
  const domain = `gui/${String(userInfo().uid)}`;
  const string = (text: string) =>
    `<string>${text.replaceAll('&', '&amp;').replaceAll('<', '&lt;')}</string>`;
  // Fails when it is not loaded, which is what this is for.
  const unload = () => run('launchctl', ['bootout', `${domain}/${label}`]).catch(() => undefined);
  return {
    isOn: () => existsSync(file),
    async enable(workerFile) {
      await save(
        file,
        `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>${string(label)}
  <key>ProgramArguments</key>
  <array>${[nodePath(), workerFile, 'serve'].map(string).join('')}</array>
  <key>EnvironmentVariables</key>
  <dict>${environment()
    .map(([key, value]) => `<key>${key}</key>${string(value)}`)
    .join('')}</dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
</dict>
</plist>
`,
      );
      return 'A Mac starts it when you log in, and stops it when you log out.';
    },
    async start() {
      await unload();
      await run('launchctl', ['bootstrap', domain, file]);
    },
    async remove() {
      if (!existsSync(file)) return;
      await unload();
      await rm(file);
    },
  };
}

const services: Partial<Record<NodeJS.Platform, () => WorkerService>> = {
  linux: systemd,
  darwin: launchAgent,
};
/** Absent where DROIDEX can't start with the PC. */
export const workerService = services[process.platform]?.();
