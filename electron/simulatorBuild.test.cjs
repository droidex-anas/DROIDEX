const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { createSimulatorBuilds } = require('./simulatorBuild.cjs');

const APP = { name: 'Droidex', bundleId: 'coffee.droidex.app' };
const SETTINGS = [
  {
    buildSettings: {
      PRODUCT_TYPE: 'com.apple.product-type.application',
      PLATFORM_NAME: 'iphonesimulator',
      TARGET_BUILD_DIR: '/products',
      WRAPPER_NAME: 'Droidex.app',
    },
  },
];

async function setUp(t, build) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'droidex-build-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const folder = path.join(root, 'ios');
  await fs.mkdir(path.join(folder, 'Droidex.xcodeproj'), { recursive: true });
  const launched = [];
  const builds = createSimulatorBuilds({
    buildsFolder: path.join(root, 'builds'),
    simulators: {
      openForRun: async () => ({
        udid: 'phone',
        signal: new AbortController().signal,
        setRun: () => {},
        install: async () => APP,
        open: async (app) => {
          launched.push(app.bundleId);
          return false;
        },
      }),
    },
    xcodebuild: async (args, signal) => {
      if (args.includes('-list')) return answer({ project: { schemes: ['Droidex'] } });
      if (args.includes('-showBuildSettings')) return answer(SETTINGS);
      return build(signal, folder);
    },
  });
  return { builds, folder, launched };
}

const answer = (found) => ({ isOk: true, stdout: JSON.stringify(found), stderr: '' });

test('a new run cancels the one before', async (t) => {
  const started = Promise.withResolvers();
  let builds = 0;
  const xcode = await setUp(t, async (signal) => {
    builds += 1;
    if (builds > 1) return { isOk: true, stdout: '', stderr: '' };
    started.resolve();
    // Xcode can still finish a build that it was asked to stop.
    await new Promise((resolve) => signal.addEventListener('abort', resolve));
    return { isOk: true, stdout: '', stderr: '' };
  });
  const first = xcode.builds.run('chat', { folder: xcode.folder });
  await started.promise;
  const second = xcode.builds.run('chat', { folder: xcode.folder });

  assert.deepEqual(await first, { state: 'cancelled' });
  assert.deepEqual(await second, { state: 'running', app: APP, traced: false });
  assert.deepEqual(xcode.launched, [APP.bundleId]);
});

test("stopping a turn cancels its agent's run and not the user's", async (t) => {
  let started = Promise.withResolvers();
  const { builds, folder } = await setUp(t, async (signal) => {
    started.resolve(signal);
    await new Promise((resolve) => signal.addEventListener('abort', resolve));
    return { isOk: true, stdout: '', stderr: '' };
  });
  const byUser = builds.run('chat', { folder });
  const usersSignal = await started.promise;
  builds.cancelByAgent('chat');
  assert.equal(usersSignal.aborted, false);

  started = Promise.withResolvers();
  const byAgent = builds.run('chat', { folder }, { byAgent: true });
  await byUser;
  await started.promise;
  builds.cancelByAgent('chat');
  assert.deepEqual(await byAgent, { state: 'cancelled' });
});

test('tells an agent how its run ended once', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const started = Promise.withResolvers();
  const built = Promise.withResolvers();
  const { builds, folder } = await setUp(t, () => {
    started.resolve();
    return built.promise;
  });
  assert.equal(await builds.wait('chat'), undefined);
  const run = builds.run('chat', { folder }, { byAgent: true });
  await started.promise;
  t.mock.timers.tick(45_000);
  assert.equal((await run).state, 'building');
  built.resolve({ isOk: true, stdout: '', stderr: '' });

  assert.equal((await builds.wait('chat')).state, 'running');
  assert.equal(await builds.wait('chat'), undefined);
});

test('reports errors, not the log', async (t) => {
  const { builds, folder } = await setUp(t, async (_signal, project) => ({
    isOk: false,
    stdout: FAILED.replaceAll('$PROJECT', project),
    stderr: '',
  }));
  assert.deepEqual(await builds.run('chat', { folder }), {
    state: 'failed',
    errors: [
      {
        file: 'Droidex/Sidebar.swift',
        line: 279,
        message: "cannot convert value of type 'String' to specified type 'Int'",
      },
      { file: 'Droidex/Sidebar.swift', line: 280, message: "cannot find 'missing' in scope" },
    ],
  });
});

// What Xcode 27.2 said, with its command lines cut short.
const FAILED = `error: the following command failed with exit code 1 but produced no further output
SwiftCompile normal arm64 $PROJECT/Droidex/Sidebar.swift (in target 'Droidex' from project 'Droidex')
$PROJECT/Droidex/Sidebar.swift:279:19: error: cannot convert value of type 'String' to specified type 'Int'
277 | }
278 | 
279 | let broken: Int = "x"
    |                   \`- error: cannot convert value of type 'String' to specified type 'Int'
280 | let other: String = missing
281 | 

$PROJECT/Droidex/Sidebar.swift:280:21: error: cannot find 'missing' in scope
278 | 
279 | let broken: Int = "x"
280 | let other: String = missing
    |                     \`- error: cannot find 'missing' in scope
281 | 
Failed frontend command:
/Applications/Xcode.app/Contents/Developer/Toolchains/XcodeDefault.xctoolchain/usr/bin/swift-frontend -frontend -c
note: Using codesigning identity override: -
** BUILD FAILED **
`;
