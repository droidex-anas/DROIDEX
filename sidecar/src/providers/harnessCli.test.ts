import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ServerEvent } from '@droidex/protocol';
import { buildHarnessInstallCommand, HarnessCliInstaller, locateInstall } from './harnessCli.js';

test('each harness installs through its documented installers', () => {
  const script = buildHarnessInstallCommand('claude', 'script');
  assert.equal(script.command, 'sh');
  // A failed download must stop before the installer runs.
  assert.match(
    script.args[1] ?? '',
    /curl -fsSL https:\/\/claude\.ai\/install\.sh[^&]*&&[^&]*bash/,
  );
  assert.deepEqual(buildHarnessInstallCommand('claude', 'brew').args, [
    'install',
    '--cask',
    'claude-code',
  ]);
  assert.deepEqual(buildHarnessInstallCommand('codex', 'npm').args, [
    'install',
    '-g',
    '@openai/codex',
  ]);
  assert.throws(() => buildHarnessInstallCommand('codex', 'script'), /no script installer/);
  const devin = buildHarnessInstallCommand('devin', 'script');
  assert.equal(devin.command, 'sh');
  assert.match(
    devin.args[1] ?? '',
    /curl -fsSL https:\/\/cli\.devin\.ai\/install\.sh -o "\$f" && bash "\$f"/,
  );
  assert.deepEqual(buildHarnessInstallCommand('devin', 'brew'), {
    command: 'brew',
    args: ['install', '--cask', 'devin-cli'],
  });
  assert.throws(() => buildHarnessInstallCommand('devin', 'npm'), /no npm installer/);
  const opencode = buildHarnessInstallCommand('opencode', 'script');
  assert.equal(opencode.command, 'sh');
  assert.match(
    opencode.args[1] ?? '',
    /curl -fsSL https:\/\/opencode\.ai\/v2\/install -o "\$f" && bash "\$f"/,
  );
  assert.deepEqual(buildHarnessInstallCommand('opencode', 'npm').args, [
    'install',
    '-g',
    '@opencode/cli',
  ]);
  assert.deepEqual(buildHarnessInstallCommand('opencode', 'brew').args, [
    'install',
    'anomalyco/tap/opencode-v2',
  ]);
  assert.deepEqual(buildHarnessInstallCommand('grok', 'brew').args, [
    'install',
    '--cask',
    'grok-build',
  ]);
  assert.throws(() => buildHarnessInstallCommand('grok', 'npm'), /no npm installer/);
  assert.deepEqual(buildHarnessInstallCommand('grok', 'powershell'), {
    command: 'powershell',
    args: ['-NoProfile', '-Command', 'irm https://x.ai/cli/unified/install.ps1 | iex'],
  });
  assert.deepEqual(buildHarnessInstallCommand('gemini', 'npm').args, [
    'install',
    '-g',
    '@google/gemini-cli',
  ]);
  assert.deepEqual(buildHarnessInstallCommand('cursor', 'brew').args, [
    'install',
    '--cask',
    'cursor-cli',
  ]);
  assert.deepEqual(buildHarnessInstallCommand('cursor', 'powershell').args, [
    '-NoProfile',
    '-Command',
    'irm https://cursor.com/install?win32=true | iex',
  ]);
  assert.deepEqual(buildHarnessInstallCommand('pi', 'npm').args, [
    'install',
    '-g',
    '@earendil-works/pi-coding-agent',
    'pi-acp',
  ]);
  assert.deepEqual(buildHarnessInstallCommand('amp', 'npm').args, [
    'install',
    '-g',
    '@ampcode/cli',
    'amp-acp',
  ]);
  assert.deepEqual(buildHarnessInstallCommand('antigravity', 'brew').args, [
    'install',
    '--cask',
    'antigravity-cli',
  ]);
  assert.deepEqual(buildHarnessInstallCommand('antigravity', 'powershell').args, [
    '-NoProfile',
    '-Command',
    'irm https://antigravity.google/cli/install.ps1 | iex',
  ]);
  assert.deepEqual(buildHarnessInstallCommand('copilot', 'npm').args, [
    'install',
    '-g',
    '@github/copilot',
  ]);
  assert.match(
    buildHarnessInstallCommand('copilot', 'script').args[1] ?? '',
    /curl -fsSL https:\/\/gh\.io\/copilot-install -o "\$f" && bash "\$f"/,
  );
});

test('locateInstall picks the updater that owns the resolved binary', () => {
  const cask = locateInstall(
    '/opt/homebrew/bin/codex',
    '/opt/homebrew/Caskroom/codex/0.156.1/bin/codex',
  );
  assert.equal(cask.source, 'homebrew');
  assert.deepEqual(cask.update, {
    command: '/opt/homebrew/bin/brew',
    args: ['upgrade', '--cask', 'codex'],
  });

  const formula = locateInstall(
    '/usr/local/bin/claude',
    '/usr/local/Cellar/claude-code/2.1.0/bin/claude',
  );
  assert.deepEqual(formula.update, {
    command: '/usr/local/bin/brew',
    args: ['upgrade', 'claude-code'],
  });

  const npm = locateInstall(
    '/Users/me/.nvm/versions/node/v22.0.0/bin/claude',
    '/Users/me/.nvm/versions/node/v22.0.0/lib/node_modules/@anthropic-ai/claude-code/cli.js',
  );
  assert.equal(npm.source, 'npm');
  assert.deepEqual(npm.update?.args, ['install', '--global', '@anthropic-ai/claude-code@latest']);
  assert.ok(npm.update?.env?.PATH?.startsWith('/Users/me/.nvm/versions/node/v22.0.0/bin'));

  const native = locateInstall(
    '/Users/me/.local/bin/claude',
    '/Users/me/.local/share/claude/versions/2.1.280',
  );
  assert.equal(native.source, 'native');
  assert.deepEqual(native.update, { command: '/Users/me/.local/bin/claude', args: ['update'] });

  const opencodeNative = locateInstall(
    '/Users/me/.opencode/bin/opencode',
    '/Users/me/.opencode/bin/opencode',
  );
  assert.equal(opencodeNative.source, 'native');
  assert.deepEqual(opencodeNative.update, {
    command: '/Users/me/.opencode/bin/opencode',
    args: ['upgrade'],
  });

  const bundled = locateInstall(
    '/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex',
    '/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex',
  );
  assert.equal(bundled.source, 'chatgpt');
  assert.equal(bundled.update, null);

  const piAdapter = locateInstall(
    '/Users/me/.nvm/versions/node/v22.0.0/bin/pi-acp',
    '/Users/me/.nvm/versions/node/v22.0.0/lib/node_modules/pi-acp/dist/index.js',
    'pi',
  );
  assert.deepEqual(piAdapter.update?.args, [
    'install',
    '--global',
    '@earendil-works/pi-coding-agent@latest',
    'pi-acp@latest',
  ]);

  const ampAdapter = locateInstall(
    '/Users/me/.nvm/versions/node/v22.0.0/bin/amp-acp',
    '/Users/me/.nvm/versions/node/v22.0.0/lib/node_modules/amp-acp/dist/index.js',
    'amp',
  );
  assert.deepEqual(ampAdapter.update?.args, [
    'install',
    '--global',
    '@ampcode/cli@latest',
    'amp-acp@latest',
  ]);

  const windowsNpm = locateInstall(
    'C:\\Users\\me\\AppData\\Roaming\\npm\\pi-acp.cmd',
    'C:\\Users\\me\\AppData\\Roaming\\npm\\node_modules\\pi-acp\\dist\\index.js',
    'pi',
  );
  assert.equal(windowsNpm.source, 'npm');
  assert.equal(windowsNpm.update?.command, 'npm');
  assert.deepEqual(windowsNpm.update?.args, [
    'install',
    '--global',
    '@earendil-works/pi-coding-agent@latest',
    'pi-acp@latest',
  ]);

  const grokCursor = locateInstall(
    '/Users/me/.local/bin/cursor-agent',
    '/Users/me/.grok/downloads/agent-host',
    'cursor',
  );
  assert.equal(grokCursor.source, 'native');
  assert.equal(grokCursor.update, null);

  const manualGemini = locateInstall(
    '/Users/me/.local/bin/gemini',
    '/Users/me/.local/bin/gemini',
    'gemini',
  );
  assert.equal(manualGemini.update, null);
});

test('a Homebrew Devin update runs the owning brew cask updater', async (t) => {
  const prefix = await mkdtemp(join(tmpdir(), 'devin-brew-'));
  const bin = join(prefix, 'bin');
  const cask = join(prefix, 'Caskroom', 'devin-cli', '1.0.0', 'bin');
  const output = join(prefix, 'brew-args.json');
  const keys = ['DEVIN_PATH', 'CLAUDE_PATH', 'CODEX_PATH', 'OPENCODE_PATH'] as const;
  const previous = keys.map((key) => process.env[key]);
  t.after(async () => {
    keys.forEach((key, index) => {
      if (previous[index] === undefined) delete process.env[key];
      else process.env[key] = previous[index];
    });
    await rm(prefix, { recursive: true, force: true });
  });
  await mkdir(bin);
  await mkdir(cask, { recursive: true });
  await writeFile(join(cask, 'devin'), '#!/bin/sh\necho "devin 1.0.0"\n', { mode: 0o755 });
  await symlink(join(cask, 'devin'), join(bin, 'devin'));
  await writeFile(
    join(bin, 'brew'),
    `#!/usr/bin/env node\nrequire('node:fs').writeFileSync(${JSON.stringify(output)}, JSON.stringify(process.argv.slice(2)));\n`,
    { mode: 0o755 },
  );
  for (const key of keys) process.env[key] = join(bin, 'devin');
  const installer = new HarnessCliInstaller(
    () => undefined,
    () => Promise.resolve(),
  );
  await installer.handle({ type: 'harness.cli.update', provider: 'devin' });
  assert.deepEqual(JSON.parse(await readFile(output, 'utf8')), ['upgrade', '--cask', 'devin-cli']);
});

test('nvm-windows npm cmd shims resolve to the package that owns the update', async (t) => {
  const platform = Object.getOwnPropertyDescriptor(process, 'platform');
  if (!platform) throw new Error('process.platform cannot be controlled');
  const base = await mkdtemp(join(tmpdir(), 'windows-npm-shim-'));
  const bin = join(base, 'nvm', 'v22');
  await mkdir(bin, { recursive: true });
  const executable = join(bin, 'pi-acp.cmd');
  await writeFile(join(bin, 'npm.cmd'), '@ECHO off\r\n');
  await writeFile(
    executable,
    '@ECHO off\r\nendLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%" "%dp0%\\node_modules\\pi-acp\\dist\\index.js" %*\r\n',
  );
  const previousPath = process.env.PI_ACP_PATH;
  process.env.PI_ACP_PATH = executable;
  Object.defineProperty(process, 'platform', { value: 'win32' });
  t.after(async () => {
    Object.defineProperty(process, 'platform', platform);
    if (previousPath === undefined) delete process.env.PI_ACP_PATH;
    else process.env.PI_ACP_PATH = previousPath;
    await rm(base, { recursive: true, force: true });
  });
  const events: ServerEvent[] = [];
  const installer = new HarnessCliInstaller(
    (event) => {
      events.push(event);
    },
    () => Promise.resolve(),
  );

  await installer.handle({ type: 'harness.cli.check' });

  const report = events.find((event) => event.type === 'harness.cli.report');
  if (report?.type !== 'harness.cli.report') assert.fail('expected harness.cli.report');
  const pi = report.clis.find((cli) => cli.provider === 'pi');
  assert.equal(pi?.installed, true);
  if (pi?.installed !== true) return;
  assert.equal(pi.source, 'npm');
  const located = locateInstall(
    executable,
    join(bin, 'node_modules', 'pi-acp', 'dist', 'index.js'),
    'pi',
  );
  assert.equal(located.update?.command, join(bin, 'npm.cmd'));
  assert.deepEqual(located.update?.args, [
    'install',
    '--global',
    '@earendil-works/pi-coding-agent@latest',
    'pi-acp@latest',
  ]);
});

test('OpenCode status reads a bare dotted version', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'opencode-version-'));
  const executable = join(dir, 'opencode');
  const previous = process.env.OPENCODE_PATH;
  t.after(async () => {
    if (previous === undefined) delete process.env.OPENCODE_PATH;
    else process.env.OPENCODE_PATH = previous;
    await rm(dir, { recursive: true, force: true });
  });
  await writeFile(executable, '#!/bin/sh\necho "1.18.30"\n', { mode: 0o755 });
  process.env.OPENCODE_PATH = executable;
  const events: ServerEvent[] = [];
  const installer = new HarnessCliInstaller(
    (event) => {
      events.push(event);
    },
    () => Promise.resolve(),
  );

  await installer.handle({ type: 'harness.cli.check' });

  const report = events.find((event) => event.type === 'harness.cli.report');
  if (report?.type !== 'harness.cli.report') assert.fail('expected harness.cli.report');
  const opencode = report.clis.find((cli) => cli.provider === 'opencode');
  assert.equal(opencode?.installed, true);
  if (opencode?.installed !== true) return;
  assert.equal(opencode.path, executable);
  assert.equal(opencode.version, '1.18.30');
});

test('a harness whose version cannot launch does not block the CLI report', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'gemini-versionless-'));
  const launcher = join(dir, 'gemini.js');
  const previousGemini = process.env.GEMINI_PATH;
  const previousPath = process.env.PATH;
  t.after(async () => {
    if (previousGemini === undefined) delete process.env.GEMINI_PATH;
    else process.env.GEMINI_PATH = previousGemini;
    if (previousPath === undefined) delete process.env.PATH;
    else process.env.PATH = previousPath;
    await rm(dir, { recursive: true, force: true });
  });
  await writeFile(launcher, 'console.log("gemini");\n', { mode: 0o755 });
  process.env.GEMINI_PATH = launcher;
  process.env.PATH = '';
  const events: ServerEvent[] = [];
  const installer = new HarnessCliInstaller(
    (event) => {
      events.push(event);
    },
    () => Promise.resolve(),
  );

  await installer.handle({ type: 'harness.cli.check' });

  const report = events.find((event) => event.type === 'harness.cli.report');
  if (report?.type !== 'harness.cli.report') assert.fail('expected harness.cli.report');
  const gemini = report.clis.find((cli) => cli.provider === 'gemini');
  assert.equal(gemini?.installed, true);
  if (gemini?.installed !== true) return;
  assert.equal(gemini.version, undefined);
});
