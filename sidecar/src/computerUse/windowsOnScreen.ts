import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { z } from 'zod';
import { childEnv } from '../childEnv.js';

const execFileAsync = promisify(execFile);

// macOS's own list of the windows on the screen, the front one first. Reading it
// needs no permission and asks no app. The IDs are written as agent-desktop does.
const LIST_WINDOWS = `ObjC.import('CoreGraphics');
const windows = $.CGWindowListCopyWindowInfo($.kCGWindowListOptionOnScreenOnly, 0);
JSON.stringify(
  ObjC.deepUnwrap(ObjC.castRefToObject(windows)).map((window) => ({
    id: 'w-' + window.kCGWindowNumber,
    pid: window.kCGWindowOwnerPID,
    layer: window.kCGWindowLayer,
    x: window.kCGWindowBounds.X,
    y: window.kCGWindowBounds.Y,
    width: window.kCGWindowBounds.Width,
    height: window.kCGWindowBounds.Height,
  })),
);`;
const windowsSchema = z.array(
  z.object({
    id: z.string(),
    pid: z.number(),
    layer: z.number(),
    x: z.number(),
    y: z.number(),
    width: z.number(),
    height: z.number(),
  }),
);

export interface ScreenPoint {
  x: number;
  y: number;
}

/** Whether a point on the screen shows the app a window belongs to, and no other app over it. */
export async function showsAppOf(windowId: string, point: Promise<ScreenPoint>): Promise<boolean> {
  const [{ x, y }, { stdout }] = await Promise.all([
    point,
    execFileAsync('/usr/bin/osascript', ['-l', 'JavaScript', '-e', LIST_WINDOWS], {
      env: childEnv(),
    }),
  ]);
  const windows = windowsSchema.parse(JSON.parse(stdout));
  const app = windows.find(({ id }) => id === windowId)?.pid;
  // Of other apps only normal windows count: the Dock keeps a clear one over the
  // whole screen. The app's own menus float above those.
  const top = windows.find(
    ({ pid, layer, ...frame }) =>
      (layer === 0 || pid === app) &&
      x >= frame.x &&
      x < frame.x + frame.width &&
      y >= frame.y &&
      y < frame.y + frame.height,
  );
  return top !== undefined && top.pid === app;
}
