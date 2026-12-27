const { spawn } = require('node:child_process');
const { createHash } = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const { text } = require('node:stream/consumers');
const { forgetModules } = require('./simulatorModules.cjs');
const { traceApp } = require('./simulatorTrace.cjs');
const { findXcodeProject } = require('./xcodeProject.cjs');

// An agent's tool call does not outlast a long build, so it hears that one is going on.
const ANSWER_MS = 45_000;
const UNUSED_MS = 14 * 24 * 60 * 60_000;
const APP = 'com.apple.product-type.application';
// CocoaPods adds a scheme for each library.
const PODS = 'Pods/Pods.xcodeproj';
const COMPILER_ERROR = /^(\/.+?):(\d+):(?:\d+:)? (?:fatal )?error: (.+)$/;
const XCODE_ERROR = /^xcodebuild: error: (.+)$/m;
const TAIL_LINES = 15;
// How long a build gets to end when it is cancelled.
const STOP_MS = 5000;

/**
 * Builds a chat's iOS app and opens it on the chat's simulator. A chat has one
 * run at a time, and a new one cancels it. What a run came to is kept with the
 * chat's simulator, and is dropped once the chat has let go of that.
 *
 * Each project has a folder of its own in `buildsFolder`, so that the user's
 * DerivedData is never touched. The project's last scheme is kept in it.
 *
 * The app is traced, so that it can tell which line each view comes from. When
 * that does not work out for a project, it is built and run without.
 */
function createSimulatorBuilds({ simulators, buildsFolder, xcodebuild = runXcodebuild }) {
  const jobs = new Map(); // appSessionId -> the run under way
  const untold = new Map(); // appSessionId -> an agent's run, until it has heard how it ended
  const turns = new Map(); // build folder -> its last build

  /** Answers once the app runs, or that it is still building after 45 seconds. */
  function run(appSessionId, input, { byAgent = false, working } = {}) {
    jobs.get(appSessionId)?.abort.abort();
    const abort = new AbortController();
    const startedAt = performance.now();
    const building = {
      state: 'building',
      scheme: input.scheme ?? path.basename(input.appPath ?? input.folder),
      // Read each time the state is sent.
      get seconds() {
        return Math.round((performance.now() - startedAt) / 1000);
      },
    };
    const job = { abort, building, byAgent };
    jobs.set(appSessionId, job);
    if (byAgent) untold.set(appSessionId, job);
    job.result = perform(appSessionId, job, input, { byAgent, working }).finally(() => {
      if (jobs.get(appSessionId) === job) jobs.delete(appSessionId);
    });
    // Whoever still waits for it hears of a failure.
    job.result.catch(() => {});
    return answer(appSessionId, job);
  }

  /** Answers like `run`, or with nothing when there is no run to hear of. */
  async function wait(appSessionId) {
    const job = jobs.get(appSessionId) ?? untold.get(appSessionId);
    return job && answer(appSessionId, job);
  }

  async function answer(appSessionId, job) {
    let timer;
    let isLate = false;
    const late = new Promise((resolve) => {
      timer = setTimeout(() => {
        isLate = true;
        resolve(job.building);
      }, ANSWER_MS);
    });
    try {
      return await Promise.race([job.result, late]);
    } finally {
      clearTimeout(timer);
      if (!isLate && untold.get(appSessionId) === job) untold.delete(appSessionId);
    }
  }

  async function perform(appSessionId, job, input, options) {
    const target = await simulators.openForRun(appSessionId, options);
    const signal = AbortSignal.any([job.abort.signal, target.signal]);
    // The user is not kept waiting for Xcode to stop.
    const aborted = new Promise((_, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    });
    aborted.catch(() => {});
    let outcome;
    try {
      signal.throwIfAborted();
      outcome = await Promise.race([aborted, buildAndOpen(target, signal, job.building, input)]);
    } catch (error) {
      const { buildErrors = [{ message: error.message }] } = error;
      outcome = signal.aborted
        ? { state: 'cancelled' }
        : { state: 'failed', errors: buildErrors.map((found) => fromFolder(input.folder, found)) };
    }
    if (jobs.get(appSessionId) === job) target.setRun(outcome);
    return outcome;
  }

  async function buildAndOpen(target, signal, building, { folder, scheme, appPath }) {
    if (appPath) {
      target.setRun(building);
      const app = await target.install(path.resolve(folder, appPath));
      return open(target, app, { folder, signal });
    }
    const project = await findXcodeProject(folder);
    if (!project) throw new Error('There is no Xcode project in this folder.');
    signal.throwIfAborted();
    building.scheme = scheme ?? path.parse(project).name;
    target.setRun(building);
    const { app, code, schemes } = await inTurn(buildFolderOf(project), async (buildFolder) => {
      signal.throwIfAborted();
      await startUsing(buildFolder);
      const xcode = createProjectBuild({
        project,
        buildFolder,
        udid: target.udid,
        folder,
        signal,
        run: (args) => xcodebuild(args, signal),
      });
      const build = async (name) => {
        building.scheme = name;
        target.setRun(building);
        await fs.writeFile(schemeFile(buildFolder), name);
        return xcode.build(name);
      };
      const known = scheme ?? (await lastScheme(buildFolder));
      let built = known && (await build(known));
      if (!built) {
        const schemes = await xcode.appSchemes();
        if (scheme || schemes.length > 1) return { schemes };
        built = await build(schemes[0]);
      }
      signal.throwIfAborted();
      return { app: await target.install(built.appPath), code: built.code };
    });
    return app ? open(target, app, { folder, code, signal }) : { state: 'choose', schemes };
  }

  async function open(target, app, project) {
    project.signal.throwIfAborted();
    return { state: 'running', app, traced: await target.open(app, project) };
  }

  // Xcode refuses a second build in a folder, and one that was cancelled takes a moment to end.
  function inTurn(buildFolder, work) {
    const turn = (turns.get(buildFolder) ?? Promise.resolve()).then(() => work(buildFolder));
    turns.set(
      buildFolder,
      turn.catch(() => {}),
    );
    return turn;
  }

  function buildFolderOf(project) {
    const hash = createHash('sha256').update(project).digest('hex').slice(0, 12);
    return path.join(buildsFolder, `${path.parse(project).name}-${hash}`);
  }

  // The time on a build folder is when it was last used.
  async function startUsing(buildFolder) {
    const now = new Date();
    await fs.mkdir(buildFolder, { recursive: true });
    await fs.utimes(buildFolder, now, now);
    for (const name of await fs.readdir(buildsFolder)) {
      const folder = path.join(buildsFolder, name);
      const { mtimeMs } = await fs.stat(folder);
      if (now - mtimeMs > UNUSED_MS) await fs.rm(folder, { recursive: true, force: true });
    }
  }

  return {
    run,
    wait,
    cancel: (appSessionId) => jobs.get(appSessionId)?.abort.abort(),
    /** Leaves a run that the user started alone. */
    cancelByAgent(appSessionId) {
      const job = jobs.get(appSessionId);
      if (job?.byAgent) job.abort.abort();
      untold.delete(appSessionId);
    },
    /** Resolves once every build has ended. */
    async cancelAll() {
      for (const { abort } of jobs.values()) abort.abort();
      await Promise.allSettled([...jobs.values()].map(({ result }) => result));
    },
  };
}

const schemeFile = (buildFolder) => path.join(buildFolder, 'droidex-scheme');

async function lastScheme(buildFolder) {
  try {
    return await fs.readFile(schemeFile(buildFolder), 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return undefined;
    throw error;
  }
}

/** What `xcodebuild` can say about one project and make of it, for one simulator. */
function createProjectBuild({ project, buildFolder, udid, folder, signal, run }) {
  const kind = project.endsWith('.xcworkspace') ? '-workspace' : '-project';
  const packages = path.join(buildFolder, 'SourcePackages');
  // Neither build could go on from the other's files.
  const traced = path.join(buildFolder, 'traced');
  const plain = path.join(buildFolder, 'plain');
  // Xcode can spell the way to the build folder in another way.
  const inBuildFolder = (derivedData) =>
    path.sep + path.relative(path.dirname(buildFolder), derivedData) + path.sep;

  const forScheme = (scheme, derivedData) => [
    ...[kind, project],
    ...['-scheme', scheme],
    ...['-configuration', 'Debug'],
    ...['-destination', `id=${udid}`],
    ...['-derivedDataPath', derivedData],
    ...['-clonedSourcePackagesDirPath', packages],
  ];

  /** The app that a scheme makes, or nothing, with the `problem` when Xcode cannot say. */
  async function describe(scheme) {
    const { isOk, stdout, stderr } = await run([
      '-showBuildSettings',
      '-json',
      ...forScheme(scheme, traced),
    ]);
    if (!isOk) return { problem: errorsIn(stderr)[0].message };
    const settings = JSON.parse(stdout).map(({ buildSettings }) => buildSettings);
    const app = settings.find(
      ({ PRODUCT_TYPE, PLATFORM_NAME }) =>
        PRODUCT_TYPE === APP && PLATFORM_NAME === 'iphonesimulator',
    );
    if (!app) return {};
    return {
      app: {
        path: path.join(app.TARGET_BUILD_DIR, app.WRAPPER_NAME),
        projectFile: app.PROJECT_FILE_PATH,
        target: app.TARGET_NAME,
        swiftFlags: app.OTHER_SWIFT_FLAGS,
      },
    };
  }

  const compile = (scheme, derivedData, settings = []) =>
    run([
      ...['build', '-quiet'],
      ...forScheme(scheme, derivedData),
      'COMPILER_INDEX_STORE_ENABLE=NO',
      // Signed for this Mac alone, which needs no account and keeps the app's entitlements.
      'CODE_SIGN_IDENTITY=-',
      ...settings,
    ]);

  /** Resolves with what the trace is about, or with nothing when the app cannot be built with one. */
  async function buildTraced(scheme, app) {
    try {
      // A project can choose the folder itself, and then a plain build would get the traced one's files.
      if (!app.path.includes(inBuildFolder(traced)))
        throw new Error('It has a build folder of its own.');
      const copies = path.join(buildFolder, 'copies');
      const { flags, code, isCurrent } = await traceApp({
        derivedData: traced,
        copies,
        app,
        folder,
        signal,
      });
      const settings = [`OTHER_SWIFT_FLAGS=$(inherited) ${flags}`];
      const { isOk, stdout, stderr } = await compile(scheme, traced, settings);
      if (!isOk) throw buildError(stdout + stderr);
      if (!(await isCurrent())) throw new Error('Its code was changed while it was built.');
      return code;
    } catch (error) {
      signal.throwIfAborted();
      const [{ message }] = error.buildErrors ?? [error];
      console.error('[simulator] %s was not traced: %s', scheme, message);
      return undefined;
    }
  }

  async function schemesOf(kind, project) {
    // `-derivedDataPath` needs a scheme, and without either the user's DerivedData is used.
    const { isOk, stdout, stderr } = await run([
      '-list',
      '-json',
      ...[kind, project],
      `-IDECustomDerivedDataLocation=${traced}`,
      ...['-clonedSourcePackagesDirPath', packages],
    ]);
    if (!isOk) throw buildError(stderr);
    const listed = JSON.parse(stdout);
    return (listed.workspace ?? listed.project).schemes ?? [];
  }

  return {
    /** Those that make an app for the iOS simulator, of which there is at least one. */
    async appSchemes() {
      const pods = path.join(path.dirname(project), PODS);
      const hasPods = await fs.stat(pods).then(
        () => true,
        () => false,
      );
      const libraries = new Set(hasPods ? await schemesOf('-project', pods) : []);
      const schemes = [];
      let problem = `${path.basename(project)} has no app for the iOS simulator.`;
      for (const scheme of await schemesOf(kind, project)) {
        if (libraries.has(scheme)) continue;
        const described = await describe(scheme);
        if (described.app) schemes.push(scheme);
        problem = described.problem ?? problem;
      }
      if (schemes.length === 0) throw new Error(problem);
      return schemes;
    },
    /**
     * Resolves with where the app is and what its trace is about, or with nothing
     * when the scheme makes none. The errors are those of a build without a trace.
     */
    async build(scheme) {
      await forgetModules(traced);
      const { app } = await describe(scheme);
      if (!app) return undefined;
      const code = await buildTraced(scheme, app);
      if (code) return { appPath: app.path, code };
      const { isOk, stdout, stderr } = await compile(scheme, plain);
      if (!isOk) throw buildError(stdout + stderr);
      return { appPath: app.path.replace(inBuildFolder(traced), inBuildFolder(plain)) };
    },
  };
}

const buildError = (output) =>
  Object.assign(new Error('The build failed.'), { buildErrors: errorsIn(output) });

/** The compiler's errors, or else what went wrong before it could run or after it had. */
function errorsIn(output) {
  const lines = output.trim().split('\n');
  const errors = new Map();
  for (const line of lines) {
    const [, file, number, message] = COMPILER_ERROR.exec(line) ?? [];
    if (file) errors.set(line, { file, line: Number(number), message });
  }
  if (errors.size > 0) return [...errors.values()];
  const [, message] = XCODE_ERROR.exec(output) ?? [];
  return [{ message: message ?? lines.slice(-TAIL_LINES).join('\n') }];
}

function fromFolder(folder, error) {
  if (!error.file) return error;
  const file = path.relative(folder, error.file);
  return file.startsWith('..') ? error : { ...error, file };
}

async function runXcodebuild(args, signal) {
  signal.throwIfAborted();
  // A group of its own, so that its compilers and the project's scripts end with it.
  // Everything else on the Mac goes first, as Xcode would take every core.
  const child = spawn('/usr/sbin/taskpolicy', ['-c', 'utility', '/usr/bin/xcodebuild', ...args], {
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: true,
  });
  let killing;
  // As Ctrl-C does.
  const stop = () => {
    signalGroup(child, 'SIGINT');
    killing = setTimeout(signalGroup, STOP_MS, child, 'SIGKILL');
  };
  signal.addEventListener('abort', stop, { once: true });
  const exited = Promise.withResolvers();
  child.once('error', exited.reject);
  child.once('close', exited.resolve);
  try {
    const [code, stdout, stderr] = await Promise.all([
      exited.promise,
      text(child.stdout),
      text(child.stderr),
    ]);
    return { isOk: code === 0, stdout, stderr };
  } finally {
    signal.removeEventListener('abort', stop);
    clearTimeout(killing);
    // A script of the project's can outlast xcodebuild.
    if (signal.aborted) signalGroup(child, 'SIGKILL');
  }
}

function signalGroup({ pid }, name) {
  // It could not be started.
  if (pid === undefined) return;
  try {
    process.kill(-pid, name);
  } catch (error) {
    // All of it has ended by itself.
    if (error.code !== 'ESRCH') throw error;
  }
}

module.exports = { createSimulatorBuilds };
