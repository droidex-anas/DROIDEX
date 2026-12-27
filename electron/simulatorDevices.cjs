const { execFile } = require('node:child_process');
const { watch: watchFolder } = require('node:fs');
const { readFile } = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { promisify } = require('node:util');
const { simulatorBodies } = require('./simulatorBody.cjs');
const { lightenStart } = require('./simulatorLoad.cjs');

const OLDEST_XCODE = 27;
// A simulator's first start can take minutes.
const SLOWEST_MS = 5 * 60_000;
const DEVICE_FOLDERS = path.join(os.homedir(), 'Library/Developer/CoreSimulator/Devices');
const FAMILIES = { iPhone: 'iphone', iPad: 'ipad' };
const STATES = { Booted: 'on', Booting: 'starting' };
const STATE_ORDER = ['on', 'starting', 'off'];
// How `simctl` ends when a part of the device refuses to start with it.
const REFUSED = 22;

const execute = promisify(execFile);

async function run(program, args, { input, env = {} } = {}) {
  const running = execute(program, args, {
    env: { ...process.env, ...env },
    maxBuffer: 32 * 1024 * 1024,
    timeout: SLOWEST_MS,
  });
  running.child.stdin.end(input);
  try {
    return (await running).stdout;
  } catch (error) {
    // Without what the tool itself says, there is only the command that failed.
    throw new Error(error.stderr?.trim() || error.message, { cause: error });
  }
}

/** The app that a property list describes, such as an app's Info.plist. */
async function appIn(plist) {
  const read = async (key) =>
    (
      await run('/usr/bin/plutil', ['-extract', key, 'raw', '-o', '-', '-'], { input: plist })
    ).trim();
  const [bundleId, name] = await Promise.all([
    read('CFBundleIdentifier'),
    read('CFBundleDisplayName').catch(() => read('CFBundleName')),
  ]);
  return { name, bundleId };
}

const newestFirst = (a, b) => b.localeCompare(a, 'en', { numeric: true });

/** The Mac's iOS simulators, read from `simctl` each time they are asked for and never polled. */
function createSimulatorDevices({
  simctl = (...args) => run('/usr/bin/xcrun', ['simctl', ...args]),
} = {}) {
  // Where Xcode describes the kind each device is, by udid. A device never changes its kind.
  const kinds = new Map();

  async function readAll() {
    const { devicetypes, runtimes, devices } = JSON.parse(await simctl('list', '--json'));
    const bundles = new Map(devicetypes.map((type) => [type.identifier, type.bundlePath]));
    for (const { udid, deviceTypeIdentifier } of Object.values(devices).flat())
      kinds.set(udid, bundles.get(deviceTypeIdentifier));
    return {
      types: devicetypes.filter(({ productFamily }) => productFamily in FAMILIES),
      runtimes: runtimes
        .filter(({ platform, isAvailable }) => platform === 'iOS' && isAvailable)
        .sort((a, b) => newestFirst(a.version, b.version)),
      devices,
    };
  }

  // With when each was last started, which tells a restart from a device that stayed on.
  async function readDevices() {
    const { types, runtimes, devices } = await readAll();
    const families = new Map(
      types.map(({ identifier, productFamily }) => [identifier, FAMILIES[productFamily]]),
    );
    return runtimes
      .flatMap((runtime) =>
        (devices[runtime.identifier] ?? [])
          .filter((device) => device.isAvailable && families.has(device.deviceTypeIdentifier))
          .map((device) => ({
            startedAt: device.lastUsedAt,
            device: {
              udid: device.udid,
              name: device.name,
              runtime: runtime.name,
              family: families.get(device.deviceTypeIdentifier),
              state: STATES[device.state] ?? 'off',
            },
          })),
      )
      .sort(
        ({ device: a }, { device: b }) =>
          STATE_ORDER.indexOf(a.state) - STATE_ORDER.indexOf(b.state) ||
          newestFirst(a.runtime, b.runtime) ||
          a.name.localeCompare(b.name, 'en', { numeric: true }),
      );
  }

  async function list() {
    return (await readDevices()).map(({ device }) => device);
  }

  async function find(udid) {
    return (await list()).find((device) => device.udid === udid);
  }

  /** What the device looks like, one for each screen it has. */
  async function bodies(udid) {
    if (!kinds.has(udid)) await readAll();
    const kind = kinds.get(udid);
    if (!kind) throw new Error('That simulator no longer exists.');
    return simulatorBodies(kind);
  }

  async function support() {
    if (process.platform !== 'darwin' || process.arch !== 'arm64')
      return { ok: false, reason: 'mac' };
    const selected = await run('/usr/bin/xcode-select', ['-p']).catch(() => '');
    if (!selected || selected.includes('CommandLineTools'))
      return { ok: false, reason: 'no-xcode' };
    try {
      const version = await run('/usr/bin/xcodebuild', ['-version']);
      if (parseInt(version.replace(/^Xcode /, ''), 10) < OLDEST_XCODE)
        return { ok: false, reason: 'old-xcode' };
      await run('/usr/bin/xcodebuild', ['-checkFirstLaunchStatus']);
    } catch {
      // Both fail until its licence is accepted and its parts are installed.
      return { ok: false, reason: 'setup' };
    }
    const { runtimes } = await readAll();
    return runtimes.length > 0 ? { ok: true } : { ok: false, reason: 'no-ios' };
  }

  async function choices() {
    const { types, runtimes } = await readAll();
    const runnable = new Set(
      runtimes.flatMap(({ supportedDeviceTypes }) =>
        supportedDeviceTypes.map(({ identifier }) => identifier),
      ),
    );
    return {
      types: types
        .filter(({ identifier }) => runnable.has(identifier))
        .map(({ identifier, name }) => ({ id: identifier, name })),
      // A folding iPhone has an iOS of its own under the same name.
      runtimes: runtimes
        .filter(({ name }, index) => runtimes.findIndex((other) => other.name === name) === index)
        .map(({ identifier, name }) => ({ id: identifier, name })),
    };
  }

  async function add({ typeId, runtimeId }) {
    const { types, runtimes, devices } = await readAll();
    const type = types.find(({ identifier }) => identifier === typeId);
    const version = runtimes.find(({ identifier }) => identifier === runtimeId)?.name;
    if (!type || !version) throw new Error('That simulator can no longer be added.');
    const runtime = runtimes.find(
      ({ name, supportedDeviceTypes }) =>
        name === version && supportedDeviceTypes.some(({ identifier }) => identifier === typeId),
    );
    if (!runtime) throw new Error(`${type.name} cannot run ${version}.`);
    const used = new Set(
      Object.values(devices)
        .flat()
        .map(({ name }) => name),
    );
    let name = type.name;
    for (let number = 2; used.has(name); number += 1) name = `${type.name} (${number})`;
    const udid = (await simctl('create', name, typeId, runtime.identifier)).trim();
    return find(udid);
  }

  /** Turns a device on, and says whether it was off. It then still has to finish starting. */
  async function boot(udid) {
    if ((await find(udid))?.state !== 'off') return false;
    for (let hasFailed = false; ; hasFailed = true) {
      try {
        await simctl('boot', udid);
        lightenStart(simctl, udid).catch((error) => {
          console.error('[simulator] A start could not be made lighter:', error);
        });
        return true;
      } catch (error) {
        if (error.cause?.code !== REFUSED) throw error;
        // Apple's rendering can refuse, and the device then counts as on but has no screen.
        await shutDown(udid);
        if (hasFailed) throw error;
      }
    }
  }

  // Asked at once, because DROIDEX may be quitting.
  async function shutDown(udid) {
    try {
      await simctl('shutdown', udid);
    } catch (error) {
      if ((await find(udid))?.state !== 'off') throw error;
    }
  }

  async function install(udid, appPath) {
    const app = await appIn(await readFile(path.join(appPath, 'Info.plist')));
    await simctl('install', udid, appPath);
    return app;
  }

  /** Opens an app anew, with `env` added to its environment. */
  async function launch(udid, bundleId, env = {}) {
    const forApp = Object.entries(env).map(([name, value]) => [`SIMCTL_CHILD_${name}`, value]);
    const args = ['simctl', 'launch', '--terminate-running-process', udid, bundleId];
    await run('/usr/bin/xcrun', args, { env: Object.fromEntries(forApp) });
  }

  /**
   * Reports the device each time it goes on or off, whoever did it, and whether
   * it was started again since the last report. No device means it was deleted.
   */
  function watch(udid, onChange) {
    let startedAt;
    let isReading = false;
    let isStale = true;
    let isClosed = false;

    async function read() {
      if (isReading) return;
      isReading = true;
      while (isStale && !isClosed) {
        isStale = false;
        // What cannot be read now is read again after the next change.
        const found = await readDevices().catch(() => undefined);
        if (isClosed || !found) continue;
        const entry = found.find(({ device }) => device.udid === udid);
        const hasRestarted = startedAt !== undefined && entry?.startedAt !== startedAt;
        startedAt = entry?.startedAt;
        onChange(entry?.device, hasRestarted);
      }
      isReading = false;
    }

    // CoreSimulator writes a device's state to this folder as it changes.
    const watcher = watchFolder(path.join(DEVICE_FOLDERS, udid), () => {
      isStale = true;
      void read();
    });
    void read();
    return () => {
      isClosed = true;
      watcher.close();
    };
  }

  return {
    support,
    list,
    bodies,
    choices,
    add,
    boot,
    /** Resolves when it has finished starting. */
    finishStarting: (udid) => simctl('bootstatus', udid),
    shutDown,
    watch,
    /** Resolves with the app it was. */
    install,
    launch,
    installedApp: async (udid, bundleId) => appIn(await simctl('appinfo', udid, bundleId)),
    openUrl: (udid, url) => simctl('openurl', udid, url),
    setAppearance: (udid, appearance) => simctl('ui', udid, 'appearance', appearance),
    setTextSize: (udid, size) => simctl('ui', udid, 'content_size', size),
  };
}

module.exports = { createSimulatorDevices };
