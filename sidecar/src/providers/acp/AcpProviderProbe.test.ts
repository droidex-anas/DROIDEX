import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import test from 'node:test';
import {
  RequestError,
  type AvailableCommand,
  type SessionConfigOption,
} from '@agentclientprotocol/sdk/unstable';
import {
  acpExecutableCandidates,
  parseAcpVersion,
  resolveAcpPath,
  wrapAcpInvocation,
} from './acpExecutable.js';
import {
  acpConfigOption,
  configModelCatalog,
  effortMetadata,
  extensionModelCatalog,
  mergeConfigOptions,
  responseConfigOptions,
} from './acpModels.js';
import { AcpCatalog } from './acpCatalog.js';
import { openCodeEnvironment } from './openCodePermissionConfig.js';
import { ACP_HARNESSES } from './acpAgents.js';
import { acpAuthRequiredError } from './acpClient.js';
import { saveAcpForkSeed } from './acpForkSeed.js';
import { AcpProvider } from './AcpProvider.js';
import { acpFixture, acpRequests, grokInstallMarkerName } from './acpTestFixture.js';
import { fakeAcpCli, fakeAcpCliSource } from './fakeAcpCli.js';

const isolatedGrok = {
  ...ACP_HARNESSES.grok,
  executableName: 'droidex-test-grok',
  userBinDirectory: '.droidex-test-grok/bin',
};

test('maps a browser-blocked Cursor login to its sign-in command', () => {
  const error = new RequestError(-32602, 'Invalid params', {
    message: 'Failed to open browser for login. Please visit: https://cursor.com/login',
  });
  assert.match(
    acpAuthRequiredError(error, ACP_HARNESSES.cursor)?.message ?? '',
    /cursor-agent login/,
  );
});

test('amp probe checks CLI account state before opening an adapter session', async (t) => {
  const cwd = await acpFixture(t, 'AMP_ACP_PATH');
  const windows = process.platform === 'win32';
  await writeFile(
    join(cwd, windows ? 'amp.cmd' : 'amp'),
    windows ? '@echo off\necho No saved accounts.\n' : '#!/bin/sh\necho "No saved accounts."\n',
    { mode: 0o755 },
  );

  const status = await new AcpProvider(ACP_HARNESSES.amp).probe(new AbortController().signal);

  assert.equal(status.readiness, 'unauthenticated');
  assert.match(status.message ?? '', /amp login/);
  assert.deepEqual(await acpRequests(cwd), []);
});

test('a missing amp companion is an install error rather than signed out', async (t) => {
  const cwd = await acpFixture(t, 'AMP_ACP_PATH');
  const previousPath = process.env.PATH;
  process.env.PATH = cwd;
  t.after(() => {
    if (previousPath === undefined) Reflect.deleteProperty(process.env, 'PATH');
    else process.env.PATH = previousPath;
  });

  const status = await new AcpProvider(ACP_HARNESSES.amp).probe(new AbortController().signal);

  assert.equal(status.readiness, 'error');
  assert.match(status.message ?? '', /requires amp on PATH/);
});

test('stock grok is not mistaken for Grok Build', async (t) => {
  const cwd = await acpFixture(t, 'GROK_PATH');
  await rm(join(cwd, grokInstallMarkerName()), { force: true });
  const stock = join(cwd, 'grok-1.0.106-macos-aarch64');
  await writeFile(stock, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  process.env.GROK_PATH = stock;
  assert.equal(resolveAcpPath(isolatedGrok), undefined);

  const command = join(cwd, 'grok');
  await writeFile(command, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  process.env.GROK_PATH = command;
  assert.equal(resolveAcpPath(isolatedGrok), undefined);
  await writeFile(join(cwd, grokInstallMarkerName()), '', { mode: 0o755 });
  assert.equal(resolveAcpPath(isolatedGrok), command);

  const unified = join(cwd, 'agent-host-2.0.15-macos-aarch64');
  await writeFile(unified, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  process.env.GROK_PATH = unified;
  assert.equal(resolveAcpPath(isolatedGrok), unified);

  if (process.platform !== 'win32') {
    const launcherBin = join(cwd, 'launcher-bin');
    const launcherLib = join(cwd, 'launcher-lib');
    await Promise.all([mkdir(launcherBin), mkdir(launcherLib)]);
    const hiddenUnified = join(launcherLib, 'agent-host-2.0.15-macos-aarch64');
    const launcher = join(launcherBin, 'grok');
    await writeFile(hiddenUnified, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    await writeFile(launcher, `#!/bin/sh\nexec -- "${hiddenUnified}" "$@"\n`, { mode: 0o755 });
    process.env.GROK_PATH = launcher;
    assert.equal(resolveAcpPath(isolatedGrok), launcher);

    const hiddenStock = join(launcherLib, 'grok-1.0.106-macos-aarch64');
    const stockLauncher = join(launcherBin, 'stock-grok');
    await writeFile(hiddenStock, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    await writeFile(stockLauncher, `#!/bin/sh\nexec "${hiddenStock}" "$@"\n`, { mode: 0o755 });
    process.env.GROK_PATH = stockLauncher;
    assert.equal(resolveAcpPath(isolatedGrok), undefined);

    const bin = join(cwd, 'layout-bin');
    const downloads = join(cwd, 'layout-downloads');
    await Promise.all([mkdir(bin), mkdir(downloads)]);
    const stockBinary = join(downloads, 'grok-1.0.106-macos-aarch64');
    const commandLink = join(bin, 'grok');
    await writeFile(stockBinary, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    await symlink(stockBinary, commandLink);
    process.env.GROK_PATH = commandLink;
    assert.equal(resolveAcpPath(isolatedGrok), undefined);

    const unifiedBinary = join(downloads, 'agent-host-2.0.15-macos-aarch64');
    const hostLink = join(bin, 'agent-host');
    await writeFile(unifiedBinary, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    await symlink(unifiedBinary, hostLink);
    await rm(commandLink);
    await symlink(hostLink, commandLink);
    assert.equal(resolveAcpPath(isolatedGrok), commandLink);
  }
});

test('grok Build agent-host shims are not accepted as Cursor CLI', async (t) => {
  if (process.platform === 'win32') return;
  const cwd = await acpFixture(t, 'CURSOR_AGENT_PATH');
  const cursor = {
    ...ACP_HARNESSES.cursor,
    executableName: 'droidex-test-cursor-agent',
  };
  const host = join(cwd, 'agent-host-2.0.15-macos-aarch64');
  const shim = join(cwd, 'cursor-agent');
  await writeFile(host, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  await symlink(host, shim);
  process.env.CURSOR_AGENT_PATH = shim;

  assert.equal(resolveAcpPath(cursor), undefined);

  const realCursor = join(cwd, 'real-cursor-agent');
  await writeFile(realCursor, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  process.env.CURSOR_AGENT_PATH = realCursor;
  assert.equal(resolveAcpPath(cursor), realCursor);
});

test('stock grok probes as missing Grok Build without opening ACP', async (t) => {
  const cwd = await acpFixture(t, 'GROK_PATH');
  await rm(join(cwd, grokInstallMarkerName()), { force: true });

  const status = await new AcpProvider(isolatedGrok).probe(new AbortController().signal);

  assert.equal(status.readiness, 'missing');
  assert.equal(status.message, isolatedGrok.installHint);
  assert.deepEqual(await acpRequests(cwd), []);
});

test('copilot probe scans per-model reasoning efforts', async (t) => {
  const cwd = await acpFixture(t, 'COPILOT_PATH');
  const status = await new AcpProvider(ACP_HARNESSES.copilot).probe(new AbortController().signal);

  assert.equal(status.readiness, 'ready', status.message);
  assert.deepEqual(
    status.models.map((model) => model.supportedReasoningEfforts),
    [undefined, ['low', 'medium', 'high', 'xhigh', 'max']],
  );
  const entries = await acpRequests(cwd);
  assert.deepEqual(
    entries
      .filter((request) => request.method === 'session/set_config_option')
      .map((request) => [request.params?.configId, request.params?.value]),
    [
      ['model', 'openai/gpt-6.1-sol'],
      ['model', 'opencode/big-pickle'],
    ],
  );
});

test('pi probe scans efforts without keeping the last model selected', async (t) => {
  const cwd = await acpFixture(t, 'PI_ACP_PATH');
  const status = await new AcpProvider(ACP_HARNESSES.pi).probe(new AbortController().signal);

  assert.equal(status.readiness, 'ready', status.message);
  assert.deepEqual(
    status.models.map((model) => model.supportedReasoningEfforts),
    [undefined, ['low', 'medium', 'high', 'xhigh', 'max']],
  );
  assert.deepEqual(
    (await acpRequests(cwd))
      .filter((request) => request.method === 'session/set_config_option')
      .map((request) => [request.params?.configId, request.params?.value]),
    [
      ['model', 'openai/gpt-6.1-sol'],
      ['model', 'opencode/big-pickle'],
    ],
  );
});

test('pi probe restores the original reasoning effort after scanning', async (t) => {
  const cwd = await acpFixture(t, 'PI_ACP_PATH', fakeAcpCliSource({ startReasoning: true }));
  const status = await new AcpProvider(ACP_HARNESSES.pi).probe(new AbortController().signal);

  assert.equal(status.readiness, 'ready', status.message);
  assert.equal(status.models[1]?.defaultReasoningEffort, 'high');
  assert.deepEqual(
    (await acpRequests(cwd))
      .filter((request) => request.method === 'session/set_config_option')
      .map((request) => [request.params?.configId, request.params?.value]),
    [
      ['model', 'opencode/big-pickle'],
      ['model', 'openai/gpt-6.1-sol'],
      ['effort', 'high'],
    ],
  );
});

test('pi probe does not scan adapters with static effort metadata', async (t) => {
  const cwd = await acpFixture(t, 'PI_ACP_PATH', fakeAcpCliSource({ agentVersion: '0.0.32' }));
  const status = await new AcpProvider(ACP_HARNESSES.pi).probe(new AbortController().signal);

  assert.equal(status.readiness, 'ready', status.message);
  assert.deepEqual(
    status.models.map((model) => model.supportedReasoningEfforts),
    [undefined, undefined],
  );
  assert.equal(
    (await acpRequests(cwd)).some((request) => request.method === 'session/set_config_option'),
    false,
  );
});

test('a JavaScript launcher without Node falls back to the next executable', async (t) => {
  const cwd = await acpFixture(t, 'OPENCODE_PATH');
  const badDir = join(cwd, 'bad');
  const goodDir = join(cwd, 'good');
  await Promise.all([mkdir(badDir), mkdir(goodDir)]);
  const badTarget = join(badDir, 'opencode.cjs');
  await writeFile(badTarget, 'console.log("bad");\n', { mode: 0o755 });
  const badExecutable = join(badDir, 'opencode');
  await symlink(badTarget, badExecutable);
  const fake = join(goodDir, 'fake.cjs');
  await writeFile(fake, fakeAcpCli);
  const goodExecutable = join(goodDir, 'opencode');
  await writeFile(goodExecutable, `#!/bin/sh\nexec "${process.execPath}" "${fake}" "$@"\n`, {
    mode: 0o755,
  });
  process.env.OPENCODE_PATH = badExecutable;
  const previousPath = process.env.PATH;
  process.env.PATH = goodDir;
  t.after(() => {
    if (previousPath === undefined) Reflect.deleteProperty(process.env, 'PATH');
    else process.env.PATH = previousPath;
  });

  const status = await new AcpProvider(ACP_HARNESSES.opencode).probe(new AbortController().signal);

  assert.equal(status.readiness, 'ready', status.message);
  assert.ok((await acpRequests(cwd)).some((request) => request.method === 'initialize'));
});

test('composes an enforcing agent permission policy without raw env overrides', () => {
  const env = openCodeEnvironment({
    PATH: '/bin',
    OPENCODE_PERMISSION: JSON.stringify({ '*': 'allow' }),
    OPENCODE_CONFIG_CONTENT: JSON.stringify({
      permission: { edit: 'allow' },
      agent: { plan: { permission: { edit: { '*': 'allow' } } } },
    }),
  });
  assert.equal(env.OPENCODE_PERMISSION, undefined);
  const config = JSON.parse(env.OPENCODE_CONFIG_CONTENT ?? '{}') as {
    default_agent?: string;
    permission?: Record<string, unknown>;
    agent?: {
      build?: { disable?: boolean; hidden?: boolean; permission?: Record<string, unknown> };
      plan?: { disable?: boolean; hidden?: boolean; permission?: Record<string, unknown> };
      general?: { permission?: Record<string, unknown> };
    };
  };
  assert.equal(config.default_agent, 'build');
  assert.equal(config.permission?.['*'], 'allow');
  assert.equal(config.permission?.edit, 'ask');
  assert.equal(config.permission?.bash, 'ask');
  assert.equal(config.agent?.build?.disable, false);
  assert.equal(config.agent?.build?.hidden, false);
  assert.equal(config.agent?.plan?.disable, false);
  assert.equal(config.agent?.plan?.hidden, false);
  assert.equal(config.agent?.build?.permission?.['*'], 'ask');
  assert.equal(config.agent?.build?.permission?.glob, 'allow');
  assert.equal(config.agent?.build?.permission?.edit, 'ask');
  assert.equal(config.agent?.build?.permission?.bash, 'ask');
  assert.equal(config.agent?.build?.permission?.execute, 'deny');
  assert.equal(config.agent?.build?.permission?.task, 'deny');
  assert.equal(config.agent?.plan?.permission?.task, 'deny');
  assert.equal(
    (config.agent?.build?.permission?.read as Record<string, unknown> | undefined)?.['*.env'],
    'ask',
  );

  const planPermission = config.agent.plan?.permission ?? {};
  assert.equal(planPermission.edit, 'deny');
  assert.equal(config.agent?.general?.permission?.edit, 'deny');
  assert.equal(config.agent?.general?.permission?.bash, 'deny');
  assert.ok(Object.keys(planPermission).indexOf('edit') > Object.keys(planPermission).indexOf('*'));
});

test('resolves semantic config roles without treating permission modes as interaction modes', () => {
  const options: SessionConfigOption[] = [
    {
      type: 'select',
      id: 'execution-environment',
      category: 'mode',
      name: 'Execution Environment',
      currentValue: 'local',
      options: [{ value: 'local', name: 'Local' }],
    },
    {
      type: 'select',
      id: 'permission',
      category: 'mode',
      name: 'Permissions',
      currentValue: 'default',
      options: [{ value: 'default', name: 'Default' }],
    },
    {
      type: 'select',
      id: 'amp-model',
      category: 'model',
      name: 'Model',
      currentValue: 'default',
      options: [{ value: 'default', name: 'Default' }],
    },
    {
      type: 'select',
      id: 'reasoning-effort',
      category: 'thought_level',
      name: 'Reasoning Effort',
      currentValue: 'medium',
      options: [{ value: 'medium', name: 'Medium' }],
    },
  ];

  assert.equal(acpConfigOption(options, 'model')?.id, 'amp-model');
  assert.equal(acpConfigOption(options, 'effort')?.id, 'reasoning-effort');
  assert.equal(acpConfigOption(options, 'mode'), undefined);
  assert.equal(
    acpConfigOption(
      [
        {
          type: 'select' as const,
          id: 'reasoning_effort',
          category: 'thought_level',
          name: 'Reasoning effort',
          currentValue: 'high',
          options: [{ value: 'high', name: 'High' }],
        },
      ],
      'effort',
    )?.id,
    'reasoning_effort',
  );
});

test('converts nested legacy model state and gates legacy modes by semantics', () => {
  const response = {
    models: {
      currentModelId: 'gemini-3-pro',
      availableModels: [{ modelId: 'gemini-3-pro', name: 'Gemini 3 Pro' }],
    },
    modes: {
      currentModeId: 'default',
      availableModes: [
        { id: 'default', name: 'Default' },
        { id: 'plan', name: 'Plan' },
      ],
    },
  };

  assert.deepEqual(responseConfigOptions(response, false), {
    options: [
      {
        type: 'select',
        id: 'model',
        category: 'model',
        name: 'Model',
        currentValue: 'gemini-3-pro',
        options: [{ value: 'gemini-3-pro', name: 'Gemini 3 Pro' }],
      },
    ],
    legacyModel: true,
    legacyMode: false,
  });
  const withModes = responseConfigOptions(response, true);
  assert.equal(withModes.legacyMode, true);
  assert.equal(acpConfigOption(withModes.options, 'mode')?.currentValue, 'default');
});

test('mixed modern config options do not hide legacy model state', () => {
  const response = {
    configOptions: [
      {
        type: 'select' as const,
        id: 'reasoning',
        category: 'thought_level',
        name: 'Reasoning',
        currentValue: 'high',
        options: [{ value: 'high', name: 'High' }],
      },
    ],
    models: {
      currentModelId: 'composer-2.5',
      availableModels: [{ modelId: 'composer-2.5', name: 'Composer 2.5' }],
    },
  };

  const converted = responseConfigOptions(response, true);
  assert.equal(acpConfigOption(converted.options, 'model')?.currentValue, 'composer-2.5');
  assert.equal(acpConfigOption(converted.options, 'effort')?.currentValue, 'high');
  assert.equal(converted.legacyModel, true);
});

test('reads per-model efforts from a catalog extension response', () => {
  const catalog = extensionModelCatalog(
    {
      models: [
        { value: 'composer-2.5', name: 'Composer 2.5', configOptions: [] },
        {
          value: 'grok-4.6',
          name: 'Grok 4.6',
          configOptions: [
            {
              type: 'select',
              id: 'effort',
              category: 'thought_level',
              name: 'Effort',
              currentValue: 'high',
              options: [
                { value: 'low', name: 'Low' },
                { value: 'high', name: 'High' },
              ],
            },
          ],
        },
      ],
    },
    'composer-2.5',
  );

  assert.equal(catalog.defaultModelId, 'composer-2.5');
  assert.deepEqual(
    catalog.models.map((model) => [model.id, model.supportedReasoningEfforts]),
    [
      ['composer-2.5', undefined],
      ['grok-4.6', ['low', 'high']],
    ],
  );
  assert.throws(() => extensionModelCatalog({ models: [{}] }, undefined), /malformed model/);
});

test('modern config updates preserve unmatched legacy selectors', () => {
  const legacyModel: SessionConfigOption = {
    type: 'select',
    id: 'model',
    category: 'model',
    name: 'Model',
    currentValue: 'composer-2.5',
    options: [{ value: 'composer-2.5', name: 'Composer 2.5' }],
  };
  const effort: SessionConfigOption = {
    type: 'select',
    id: 'reasoning',
    category: 'thought_level',
    name: 'Reasoning',
    currentValue: 'medium',
    options: [{ value: 'medium', name: 'Medium' }],
  };

  assert.deepEqual(mergeConfigOptions([legacyModel, effort], [effort], new Set(['model'])), [
    legacyModel,
    effort,
  ]);
  const modernModel = { ...legacyModel, name: 'Modern model' };
  assert.deepEqual(
    mergeConfigOptions([legacyModel, effort], [modernModel, effort], new Set(['model'])),
    [modernModel, effort],
  );
});

test('parses bare and prefixed Acp versions', () => {
  assert.equal(parseAcpVersion('1.18.30\n'), '1.18.30');
  assert.equal(parseAcpVersion('opencode v1.18.30'), '1.18.30');
  assert.equal(parseAcpVersion('opencode 2.0.0-beta.1'), '2.0.0-beta.1');
  assert.equal(parseAcpVersion('not a version'), undefined);
});

test(
  'falls back past broken wrapper candidates',
  { skip: process.platform === 'win32' },
  async (t) => {
    const dir = await mkdtemp(join(tmpdir(), 'opencode-executable-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const envDir = join(dir, 'env');
    const brokenDir = join(dir, 'broken');
    const validDir = join(dir, 'valid');
    await Promise.all([mkdir(envDir), mkdir(brokenDir), mkdir(validDir)]);
    const missingTarget = join(dir, 'removed', 'opencode');
    const wrapper = `#!/bin/sh\nexec "${missingTarget}" "$@"\n`;
    const envCandidate = join(envDir, 'opencode');
    const brokenCandidate = join(brokenDir, 'opencode');
    const validCandidate = join(validDir, 'opencode');
    await writeFile(envCandidate, wrapper, { mode: 0o755 });
    await writeFile(brokenCandidate, wrapper, { mode: 0o755 });
    await writeFile(validCandidate, '#!/bin/sh\nexit 0\n', { mode: 0o755 });

    const previousAcpPath = process.env.OPENCODE_PATH;
    const previousPath = process.env.PATH;
    process.env.OPENCODE_PATH = envCandidate;
    process.env.PATH = [brokenDir, validDir].join(delimiter);
    t.after(() => {
      if (previousAcpPath === undefined) delete process.env.OPENCODE_PATH;
      else process.env.OPENCODE_PATH = previousAcpPath;
      if (previousPath === undefined) delete process.env.PATH;
      else process.env.PATH = previousPath;
    });

    assert.deepEqual(acpExecutableCandidates(ACP_HARNESSES.opencode).slice(0, 3), [
      envCandidate,
      brokenCandidate,
      validCandidate,
    ]);
    assert.equal(resolveAcpPath(ACP_HARNESSES.opencode), validCandidate);
  },
);

test('wrapper target checks only static exec targets', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'acp-wrapper-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const target = join(dir, 'target');
  const spacedDirectory = join(dir, 'spaced directory');
  const spacedTarget = join(spacedDirectory, 'target');
  const wrapper = join(dir, 'opencode');
  const partialWrapper = join(dir, 'opencode-partial');
  const redirectWrapper = join(dir, 'opencode-redirect');
  const variableWrapper = join(dir, 'opencode-variable');
  const globWrapper = join(dir, 'opencode-glob');
  const globTargetDirectory = join(dir, 'glob-target');
  await mkdir(spacedDirectory);
  await mkdir(globTargetDirectory);
  await writeFile(target, '', { mode: 0o755 });
  await writeFile(spacedTarget, '', { mode: 0o755 });
  await writeFile(join(globTargetDirectory, 'target'), '', { mode: 0o755 });
  await writeFile(
    wrapper,
    `#!/bin/sh\nexec "${target}" --log "${join(dir, 'missing.log')}" "$@"\n`,
    { mode: 0o755 },
  );
  await writeFile(partialWrapper, `#!/bin/sh\nexec ${dir}/"spaced directory/target" "$@"\n`, {
    mode: 0o755,
  });
  await writeFile(
    redirectWrapper,
    `#!/bin/sh\nexec ${dir}/"spaced directory/target">/dev/null 2>&1\n`,
    { mode: 0o755 },
  );
  await writeFile(
    variableWrapper,
    `#!/bin/sh\nVERSION=v1\nexec "${dir}/$VERSION/opencode" "$@"\n`,
    { mode: 0o755 },
  );
  await writeFile(globWrapper, `#!/bin/sh\nexec ${dir}/glob-*/target "$@"\n`, { mode: 0o755 });

  const previous = process.env.OPENCODE_PATH;
  t.after(() => {
    if (previous === undefined) delete process.env.OPENCODE_PATH;
    else process.env.OPENCODE_PATH = previous;
  });
  process.env.OPENCODE_PATH = wrapper;
  assert.equal(resolveAcpPath(ACP_HARNESSES.opencode), wrapper);
  process.env.OPENCODE_PATH = partialWrapper;
  assert.equal(resolveAcpPath(ACP_HARNESSES.opencode), partialWrapper);
  process.env.OPENCODE_PATH = redirectWrapper;
  assert.equal(resolveAcpPath(ACP_HARNESSES.opencode), redirectWrapper);
  process.env.OPENCODE_PATH = variableWrapper;
  assert.equal(resolveAcpPath(ACP_HARNESSES.opencode), variableWrapper);
  process.env.OPENCODE_PATH = globWrapper;
  assert.equal(resolveAcpPath(ACP_HARNESSES.opencode), globWrapper);
});

test('uses executable extensions for Windows user install fallbacks', (t) => {
  const platform = Object.getOwnPropertyDescriptor(process, 'platform');
  if (!platform) throw new Error('process.platform cannot be controlled');
  const previousAcpPath = process.env.OPENCODE_PATH;
  const previousPath = process.env.PATH;
  const previousPathExt = process.env.PATHEXT;
  Object.defineProperty(process, 'platform', { value: 'win32' });
  delete process.env.OPENCODE_PATH;
  delete process.env.PATH;
  process.env.PATHEXT = '.EXE;.CMD';
  t.after(() => {
    Object.defineProperty(process, 'platform', platform);
    if (previousAcpPath === undefined) delete process.env.OPENCODE_PATH;
    else process.env.OPENCODE_PATH = previousAcpPath;
    if (previousPath === undefined) delete process.env.PATH;
    else process.env.PATH = previousPath;
    if (previousPathExt === undefined) delete process.env.PATHEXT;
    else process.env.PATHEXT = previousPathExt;
  });

  const directory = join(homedir(), '.opencode', 'bin');
  const candidates = acpExecutableCandidates(ACP_HARNESSES.opencode);
  const executable = candidates.indexOf(join(directory, 'opencode.EXE'));
  const extensionless = candidates.indexOf(join(directory, 'opencode'));
  const npmCmd = candidates.indexOf(join(homedir(), 'AppData', 'Roaming', 'npm', 'opencode.CMD'));
  assert.notEqual(executable, -1);
  assert.equal(extensionless, -1);
  assert.notEqual(npmCmd, -1);
  const shim = 'C:\\npm\\opencode.cmd';
  const shimDirectory = dirname(shim);
  assert.deepEqual(wrapAcpInvocation(shim, ['acp'], { PATH: '.' }), {
    execPath: 'cmd.exe',
    execArgs: ['/d', '/s', '/c', String.raw`"C:\npm\opencode.cmd ^^^"acp^^^""`],
    env: {
      PATH: shimDirectory === '.' ? '.' : `${shimDirectory}${delimiter}.`,
    },
    windowsVerbatimArguments: true,
  });
  assert.deepEqual(
    wrapAcpInvocation('C:\\Program Files\\npm\\opencode.cmd', ['a&b', '100%', 'x^y']).execArgs[3],
    String.raw`"C:\Program^ Files\npm\opencode.cmd ^^^"a^^^&b^^^" ^^^"100^^^%^^^" ^^^"x^^^^y^^^""`,
  );
});

test('finds the Grok unified installer bin directory', () => {
  const executable = join(homedir(), '.grok', 'bin', 'grok');
  assert.ok(
    acpExecutableCandidates(ACP_HARNESSES.grok).some(
      (candidate) => candidate === executable || candidate.startsWith(`${executable}.`),
    ),
  );
});

test('prepends the executable bin directory for sibling adapter commands', () => {
  const executable = join('/cli', 'bin', 'pi-acp');
  const invocation = wrapAcpInvocation(executable, [], { PATH: '/bin' });
  assert.equal(invocation.env.PATH, `${join('/cli', 'bin')}${delimiter}/bin`);
});

test('preserves mixed-case Windows Path while prepending the harness directory', (t) => {
  const platform = Object.getOwnPropertyDescriptor(process, 'platform');
  if (!platform) throw new Error('process.platform cannot be controlled');
  Object.defineProperty(process, 'platform', { value: 'win32' });
  t.after(() => Object.defineProperty(process, 'platform', platform));

  const invocation = wrapAcpInvocation('C:/npm/pi-acp.cmd', [], { Path: 'C:/Windows' });
  assert.equal(invocation.env.Path, `C:/npm${delimiter}C:/Windows`);
  assert.equal(invocation.env.PATH, undefined);
});

test('opencode fork seeds keep their pre-ACP location', async (t) => {
  const base = await mkdtemp(join(tmpdir(), 'acp-seed-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  const previousUserData = process.env.DROIDEX_USER_DATA_DIR;
  process.env.DROIDEX_USER_DATA_DIR = base;
  t.after(() => {
    if (previousUserData === undefined) delete process.env.DROIDEX_USER_DATA_DIR;
    else process.env.DROIDEX_USER_DATA_DIR = previousUserData;
  });

  await saveAcpForkSeed('opencode', 'session 1', 'Earlier conversation');
  assert.equal(
    await readFile(
      join(base, 'provider-sessions', 'opencode-fork-seeds', 'session%201.txt'),
      'utf8',
    ),
    'Earlier conversation',
  );
});

test('annotates each ACP model only with its own valid effort scan', () => {
  const model: SessionConfigOption = {
    id: 'model',
    name: 'Model',
    category: 'model',
    type: 'select',
    currentValue: 'openai/gpt-6.1-sol',
    options: [
      { value: 'openai/gpt-6.1-sol', name: 'GPT-6.1 Sol' },
      { value: 'opencode-go/hy3', name: 'Hy3' },
      { value: 'opencode-go/step-5', name: 'Step 5' },
    ],
  };
  const effort = (currentValue: string, values: string[]): SessionConfigOption => ({
    id: 'effort',
    name: 'Effort',
    category: 'thought_level',
    type: 'select',
    currentValue,
    options: values.map((value) => ({ value, name: value })),
  });
  const efforts = new Map([
    [
      'openai/gpt-6.1-sol',
      effortMetadata(effort('default', ['low', 'medium', 'high', 'xhigh', 'max', 'default'])),
    ],
    ['opencode-go/hy3', effortMetadata(effort('none', ['none', 'thinking', 'low', 'high']))],
  ]);

  const catalog = configModelCatalog(model, efforts);
  assert.equal(catalog.defaultModelId, 'openai/gpt-6.1-sol');
  assert.deepEqual(
    catalog.models.map((row) => [
      row.id,
      row.isDefault,
      row.supportedReasoningEfforts,
      row.defaultReasoningEffort,
    ]),
    [
      ['openai/gpt-6.1-sol', true, ['low', 'medium', 'high', 'xhigh', 'max'], undefined],
      ['opencode-go/hy3', false, ['none', 'low', 'high'], 'none'],
      ['opencode-go/step-5', false, undefined, undefined],
    ],
  );
});

test('deduplicates repeated ACP model values at the catalog boundary', () => {
  const model: SessionConfigOption = {
    id: 'model',
    name: 'Model',
    category: 'model',
    type: 'select',
    currentValue: 'auto',
    options: [
      { value: 'auto', name: 'Auto' },
      { value: 'auto', name: 'Auto' },
      { value: 'gpt-6.2-sol', name: 'GPT-6.2 Sol' },
    ],
  };

  const catalog = configModelCatalog(model, new Map());
  assert.deepEqual(
    catalog.models.map((row) => [row.id, row.displayName, row.isDefault]),
    [
      ['auto', 'Auto', true],
      ['gpt-6.2-sol', 'GPT-6.2 Sol', false],
    ],
  );
});

test('publishes Acp commands once and hides client-owned modes', async () => {
  const catalog = new AcpCatalog(ACP_HARNESSES.opencode);
  const updates: string[][] = [];
  const stop = catalog.onCatalogUpdated((items) => updates.push(items.map((item) => item.name)));
  const commands: AvailableCommand[] = [
    {
      name: 'review',
      description: 'Review code',
      _meta: { 'opencode/category': 'Skills' },
    },
    { name: 'build', description: 'Build mode' },
    { name: 'plan', description: 'Plan mode' },
  ];

  catalog.update(commands);
  catalog.update(commands.map((command) => ({ ...command })));
  assert.deepEqual(updates, [['review']]);
  assert.deepEqual(
    (await catalog.catalogItems()).map((item) => [
      item.kind,
      item.scope,
      item.location,
      item.filePath,
    ]),
    [['command', 'system', 'builtin', 'opencode://command/review']],
  );

  stop();
  catalog.update([...commands, { name: 'compact', description: 'Compact the session' }]);
  assert.deepEqual(updates, [['review']]);
});
