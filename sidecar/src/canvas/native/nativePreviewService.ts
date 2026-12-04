// The owner of live native previews: one device relay for the sidecar's life,
// and the boot/install/launch/load sequence that makes a SwiftUI frame's
// current revision appear on its simulator. Everything here is idempotent —
// the renderer asks when a device frame shows, the agent's writes ask again
// through the same path, and a device that is already up costs a no-op.

import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { DeviceRelay } from './deviceRelay.js';
import {
  bootDevice,
  deviceState,
  installApp,
  launchApp,
  pickDevice,
  listDevices,
  screenPoints,
  type SimDevice,
} from './simctl.js';
import {
  canvasHostAppPath,
  canvasCaptureBinaryPath,
  ensureCanvasHostBuilt,
  CANVAS_HOST_BUNDLE_ID,
  nativeDesignsSupported,
} from './hostApp.js';
import { nativeDylibPath } from './nativePaths.js';
import type { CanvasFrame } from '@droidex/protocol';

/** One device boot + host launch per udid at a time; repeat callers join it. */
const pending = new Map<string, Promise<void>>();

export class NativePreviewService {
  readonly relay = new DeviceRelay();
  /** One capture-helper process per device, streaming the real simulator window. */
  private readonly captures = new Map<string, ChildProcess>();
  /** The revision each device's host should be showing, replayed when a host reconnects. */
  private readonly desired = new Map<string, { dylibPath: string; revisionId: string }>();

  constructor() {
    // A relaunched host opens a fresh socket having missed every load sent to
    // the old one; replay its design as soon as it connects.
    this.relay.onHostConnect = (udid) => {
      const design = this.desired.get(udid);
      if (design) this.relay.loadDesign(udid, design.dylibPath, design.revisionId);
    };
  }

  /** The relay's viewer port, starting the server on first ask. */
  streamPort(): Promise<number> {
    return this.relay.start();
  }

  /** What the device tooling can offer, for the agent's device listing. */
  devices(): Promise<SimDevice[]> {
    return listDevices();
  }

  supported(): boolean {
    return nativeDesignsSupported() && canvasHostAppPath() !== null;
  }

  /**
   * Makes one SwiftUI frame live: boots or adopts its device, installs and
   * launches the host app, waits for it to connect, and loads the frame's
   * current revision if it built. Resolves once the host is connected; the
   * load command itself is fire-and-forget because the host answers nothing.
   */
  async present(frame: CanvasFrame): Promise<{ streaming: boolean }> {
    if (frame.runtime !== 'swiftui' || !frame.device) return { streaming: false };
    if (!this.supported()) return { streaming: false };
    const { udid } = frame.device;
    const key = udid;
    let booting = pending.get(key);
    if (!booting) {
      booting = this.bringUp(udid).finally(() => pending.delete(key));
      pending.set(key, booting);
    }
    await booting;
    if (!this.relay.hasHost(udid)) return { streaming: false };
    if (frame.revisionId) {
      const dylib = nativeDylibPath(frame.designId, frame.revisionId);
      if (existsSync(dylib)) {
        this.desired.set(udid, { dylibPath: dylib, revisionId: frame.revisionId });
        this.relay.loadDesign(udid, dylib, frame.revisionId);
      }
    }
    return { streaming: true };
  }

  /** Boots the device and connects its host, unless both already happened. */
  private async bringUp(udid: string): Promise<void> {
    const app = canvasHostAppPath() ?? (await ensureCanvasHostBuilt());
    if (!app) return;
    const port = await this.relay.start();
    if ((await deviceState(udid)) !== 'Booted') await bootDevice(udid);
    if (this.relay.hasHost(udid)) return;
    await installApp(udid, app);
    await launchApp(udid, CANVAS_HOST_BUNDLE_ID, {
      CANVAS_HOST_PORT: String(port),
      CANVAS_DEVICE_UDID: udid,
    });
    // The host connects within a second or two of launch; give it a bounded wait.
    const deadline = Date.now() + 10_000;
    while (!this.relay.hasHost(udid) && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 150));
    }
    this.startCapture(udid, port);
  }

  /**
   * Streams the real simulator window — bezel, buttons, island and all —
   * alongside the host app's own screen-only stream. The window only exists
   * while Simulator.app is open, so it is opened first; when the helper can
   * not run (screen recording permission missing, no window yet) the host's
   * own stream still carries the design and input keeps working.
   */
  private startCapture(udid: string, port: number): void {
    if (this.captures.has(udid)) return;
    const binary = canvasCaptureBinaryPath();
    if (!binary) return;
    // Xcode 26 and earlier render devices in Simulator.app; Xcode 27 moved
    // them into Device Hub, which a device URL opens on the right window.
    execFile('open', ['-a', 'Simulator'], (error) => {
      if (!error) return;
      execFile('open', ['-a', 'DeviceHub', `devices:///manage/select?id=${udid}`], () => undefined);
    });
    void (async () => {
      const device = (await listDevices()).find((entry) => entry.udid === udid);
      if (!device) return;
      const points = await screenPoints(device.name);
      const args = ['--udid', udid, '--device-name', device.name, '--port', String(port)];
      if (points) args.push('--points', `${String(points.width)}x${String(points.height)}`);
      const child = spawn(binary, args, { stdio: 'ignore' });
      this.captures.set(udid, child);
      child.on('exit', () => {
        if (this.captures.get(udid) === child) this.captures.delete(udid);
      });
    })();
  }

  /** Resolves the device a new frame binds to: the asked one, else a sensible default. */
  async resolveDevice(asked?: { udid?: string; name?: string }): Promise<SimDevice | null> {
    const devices = await listDevices();
    if (asked?.udid) {
      const byUdid = devices.find((device) => device.udid === asked.udid);
      if (byUdid) return byUdid;
    }
    if (asked?.name) {
      const byName = devices.find((device) => device.name === asked.name);
      if (byName) return byName;
    }
    return pickDevice(asked?.name);
  }

  async close(): Promise<void> {
    for (const child of this.captures.values()) child.kill();
    this.captures.clear();
    await this.relay.close();
  }
}

let shared: NativePreviewService | null = null;

/** The sidecar's one native preview service, created on first ask. */
export function nativePreviews(): NativePreviewService {
  shared ??= new NativePreviewService();
  return shared;
}
