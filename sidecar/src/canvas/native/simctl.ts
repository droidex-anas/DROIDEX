// The sidecar's handle on Xcode's simulator control. Everything here is a
// thin async wrapper over `xcrun simctl`; device state is never cached beyond
// one call, because the user can boot or erase devices outside DROIDEX.

import { execFile } from 'node:child_process';
import { join } from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export interface SimDevice {
  udid: string;
  name: string;
  state: string;
  runtime: string;
  available: boolean;
}

interface SimctlListOutput {
  devices: Record<
    string,
    {
      udid: string;
      name: string;
      state: string;
      isAvailable?: boolean;
      availabilityError?: string;
    }[]
  >;
}

async function simctl(args: string[]): Promise<string> {
  const { stdout } = await execFileAsync('xcrun', ['simctl', ...args], {
    maxBuffer: 16 * 1024 * 1024,
  });
  return stdout;
}

/** Every available iOS simulator, booted or not, newest runtimes first. */
export async function listDevices(): Promise<SimDevice[]> {
  const stdout = await simctl(['list', 'devices', 'available', '-j']);
  const parsed = JSON.parse(stdout) as SimctlListOutput;
  const devices: SimDevice[] = [];
  for (const [runtime, entries] of Object.entries(parsed.devices)) {
    if (!runtime.includes('iOS')) continue;
    for (const entry of entries) {
      if (entry.isAvailable === false) continue;
      devices.push({
        udid: entry.udid,
        name: entry.name,
        state: entry.state,
        runtime,
        available: true,
      });
    }
  }
  return devices.sort((a, b) => b.runtime.localeCompare(a.runtime));
}

/** The first booted device, or the best iPhone to boot when none is up. */
export async function pickDevice(preferredName?: string): Promise<SimDevice | null> {
  const devices = await listDevices();
  if (preferredName) {
    const named = devices.find((device) => device.name === preferredName);
    if (named) return named;
  }
  const booted = devices.find((device) => device.state === 'Booted');
  if (booted) return booted;
  const iphone = devices.find((device) => device.name.startsWith('iPhone'));
  if (iphone) return iphone;
  return devices.length > 0 ? devices[0] : null;
}

/** The logical screen size in points for a device type name, or null when unknown. */
export async function screenPoints(
  deviceName: string,
): Promise<{ width: number; height: number } | null> {
  try {
    const stdout = await simctl(['list', 'devicetypes', '-j']);
    const parsed = JSON.parse(stdout) as {
      devicetypes: { name: string; bundlePath: string }[];
    };
    const type = parsed.devicetypes.find((entry) => entry.name === deviceName);
    if (!type) return null;
    const { stdout: plistJson } = await execFileAsync('plutil', [
      '-convert',
      'json',
      '-o',
      '-',
      join(type.bundlePath, 'Contents', 'Resources', 'capabilities.plist'),
    ]);
    const capabilities = JSON.parse(plistJson) as {
      capabilities?: { displays?: { width: number; height: number; scale: number }[] };
    };
    const main = capabilities.capabilities?.displays?.[0];
    if (!main || main.scale === 0) return null;
    return { width: main.width / main.scale, height: main.height / main.scale };
  } catch {
    return null;
  }
}

export async function bootDevice(udid: string): Promise<void> {
  try {
    await simctl(['boot', udid]);
  } catch (error) {
    // "Unable to boot device in current state: Booted" is success for our purposes.
    if (!(error instanceof Error) || !error.message.includes('Booted')) throw error;
  }
}

export async function deviceState(udid: string): Promise<string | null> {
  const devices = await listDevices();
  return devices.find((device) => device.udid === udid)?.state ?? null;
}

export async function installApp(udid: string, appPath: string): Promise<void> {
  await simctl(['install', udid, appPath]);
}

/** Launch one app, passing the relay port the host connects back to. */
// simctl passes the child only variables prefixed SIMCTL_CHILD_ in its own
// environment; the prefix is stripped in the launched process.
export async function launchApp(
  udid: string,
  bundleId: string,
  environment: Record<string, string>,
): Promise<void> {
  await execFileAsync(
    'xcrun',
    ['simctl', 'launch', '--terminate-running-process', udid, bundleId],
    {
      env: {
        ...process.env,
        ...Object.fromEntries(
          Object.entries(environment).map(([key, value]) => [`SIMCTL_CHILD_${key}`, value]),
        ),
      },
      maxBuffer: 4 * 1024 * 1024,
    },
  );
}
