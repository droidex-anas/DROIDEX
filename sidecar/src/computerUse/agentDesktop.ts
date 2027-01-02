import { execFile, type ExecFileException } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { AGENT_CURSORS, type AgentCursorLook } from '@droidex/protocol';
import { z } from 'zod';
import { childEnv } from '../childEnv.js';
import type { DesktopBackend } from './desktopBackend.js';
import { showsAppOf, type ScreenPoint } from './windowsOnScreen.js';

const execFileAsync = promisify(execFile);
const IDLE_MS = 5 * 60_000;
const CALL_TIMEOUT_MS = 60_000;
const CURSOR_NAME_CHARS = 60;
const MAX_OUTPUT_BYTES = 32 * 1024 * 1024;
/** The long edge of a screenshot, the size models read without rescaling it. */
const SCREENSHOT_EDGE_PX = 1568;

export const responseSchema = z.union([
  z.object({ ok: z.literal(true), data: z.unknown() }),
  z.object({
    ok: z.literal(false),
    error: z.object({ code: z.string(), message: z.string() }),
  }),
]);
const permissionsSchema = z.object({ screen_recording: z.object({ state: z.string() }) });
const sessionSchema = z.object({ session_id: z.string() });
const rectSchema = z.object({
  x: z.number(),
  y: z.number(),
  width: z.number().positive(),
  height: z.number().positive(),
});
const boundsSchema = z.object({ value: rectSchema });
export const windowsSchema = z.array(
  z.object({ id: z.string(), title: z.string().nullish(), bounds: rectSchema.nullish() }),
);
export const appsSchema = z.object({
  apps: z.array(
    z.object({
      name: z.string(),
      pid: z.number(),
      bundle_id: z.string().nullish(),
      presentation: z.string().nullish(),
    }),
  ),
});

/** What DROIDEX ships for computer use. */
export interface AgentDesktopFiles {
  program: string;
  /** A picture of each cursor look, all with the tip at the same place. */
  cursors: string;
}

export class AgentDesktopError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export interface RunningApp {
  name: string;
  pid: number;
  bundleId: string;
  /** Shows in the Dock, unlike helpers and menu bar items. */
  isForeground: boolean;
}

export type AppWindow = z.infer<typeof windowsSchema>[number];

/** An element an action is for, and the window it was read in. */
interface ElementInWindow {
  ref: string;
  windowId: string;
}

export interface Call {
  /** Text goes in here, never as an argument other programs can list. */
  input?: string | undefined;
  /** What the chat's cursor moves to. */
  target?: ElementInWindow | undefined;
}

export interface Screenshot {
  data: string;
  width: number;
  height: number;
}

interface Session {
  id: Promise<string>;
  /** How its cursor was last set up, unset while it is off the screen. */
  cursor?: string | undefined;
  idle?: NodeJS.Timeout;
}

/**
 * Runs the bundled agent-desktop, one short process per call. What outlives a
 * call is a chat's session: its snapshots on disk and the small process that
 * draws the agent's cursor. It starts with the chat's first call and ends once
 * the chat has been idle or closes.
 */
export class AgentDesktop implements DesktopBackend {
  private readonly sessions = new Map<string, Session>();
  /** Each chat at work, in apps or the browser, and its place among them. */
  private readonly places = new Map<string, { place: number; idle: NodeJS.Timeout }>();
  private ready?: Promise<void>;

  constructor(
    private readonly files: AgentDesktopFiles,
    private readonly home: string,
    private readonly cursor: (chat: string) => { name: string; look: AgentCursorLook },
  ) {}

  /** The first chat at work has the look the user chose, the ones beside it the next. */
  cursorLook(chat: string): AgentCursorLook {
    const turn = AGENT_CURSORS.indexOf(this.cursor(chat).look) + this.placeOf(chat);
    return AGENT_CURSORS[turn % AGENT_CURSORS.length];
  }

  // The lowest free place, given up once the chat has done nothing for a while.
  private placeOf(chat: string): number {
    const current = this.places.get(chat);
    clearTimeout(current?.idle);
    const taken = [...this.places.values()].map(({ place }) => place);
    let place = 0;
    while (taken.includes(place)) place += 1;
    place = current?.place ?? place;
    const idle = setTimeout(() => this.places.delete(chat), IDLE_MS).unref();
    this.places.set(chat, { place, idle });
    return place;
  }

  /** Runs one command for a chat. */
  async run(chat: string, args: string[], { input, target }: Call = {}): Promise<unknown> {
    const session = this.session(chat);
    clearTimeout(session.idle);
    try {
      const id = await session.id;
      if (target) await this.setUpCursor(chat, session, target);
      return await this.exec(args, { session: id, input });
    } finally {
      // Calls can overlap: only the last one to finish starts the wait.
      if (this.sessions.get(chat) === session) this.keep(chat);
    }
  }

  /** Starts a chat's idle wait over, such as while the user decides on its next step. */
  keep(chat: string): void {
    const session = this.sessions.get(chat);
    if (!session) return;
    clearTimeout(session.idle);
    session.idle = setTimeout(() => void this.end(chat), IDLE_MS).unref();
  }

  /** The running apps. Needs no session and no macOS permission. */
  async listApps(): Promise<RunningApp[]> {
    const { apps } = appsSchema.parse(await this.exec(['list-apps']));
    return apps.flatMap(({ name, pid, bundle_id: bundleId, presentation }) =>
      bundleId ? [{ name, pid, bundleId, isForeground: presentation === 'foreground' }] : [],
    );
  }

  /** An app's windows, the front one first. */
  async windows(bundleId: string): Promise<AppWindow[]> {
    return windowsSchema.parse(await this.exec(['list-windows', '--app', bundleId]));
  }

  /**
   * A picture of a window, in base64. macOS takes it, since the program's own
   * pictures carry the window's shadow, which leaves a frame around it. A JPEG
   * is smaller, but shows white behind the window's round corners.
   */
  async screenshot(windowId: string, format: 'jpeg' | 'png'): Promise<Screenshot> {
    const file = join(this.home, `${randomUUID()}.png`);
    try {
      await mkdir(this.home, { recursive: true });
      await this.capture(windowId, file);
      const png = await readFile(file);
      const [width, height] = [png.readUInt32BE(16), png.readUInt32BE(20)];
      await execFileAsync('/usr/bin/sips', [
        ...['-s', 'format', format, '-s', 'formatOptions', '80'],
        ...['-Z', String(Math.min(SCREENSHOT_EDGE_PX, Math.max(width, height)))],
        ...[file, '--out', file],
      ]);
      return { data: await readFile(file, 'base64'), width, height };
    } finally {
      await rm(file, { force: true });
    }
  }

  private async capture(windowId: string, file: string): Promise<void> {
    try {
      const number = windowId.replace('w-', '');
      await execFileAsync('/usr/sbin/screencapture', ['-x', '-o', '-l', number, file]);
    } catch (error) {
      // It fails the same way for a closed window and without the permission.
      const allowed = permissionsSchema.parse(await this.exec(['permissions']));
      if (allowed.screen_recording.state === 'granted') throw error;
      throw new AgentDesktopError('PERM_DENIED', 'Screen Recording permission not granted');
    }
  }

  /** The middle of an element now, as a share of its window's width and height. */
  async pointInWindow(
    chat: string,
    ref: string,
    { bounds: frame }: AppWindow,
  ): Promise<{ x: number; y: number; look: AgentCursorLook } | null> {
    const session = await this.sessions.get(chat)?.id;
    if (!session || !frame) return null;
    const middle = await this.middleOf(ref, session);
    const x = (middle.x - frame.x) / frame.width;
    const y = (middle.y - frame.y) / frame.height;
    const isInside = x >= 0 && x <= 1 && y >= 0 && y <= 1;
    return isInside ? { x, y, look: this.cursorLook(chat) } : null;
  }

  private async middleOf(ref: string, session: string): Promise<ScreenPoint> {
    const { value } = boundsSchema.parse(
      await this.exec(['get', ref, '--property', 'bounds'], { session }),
    );
    return { x: value.x + value.width / 2, y: value.y + value.height / 2 };
  }

  /** Ends a chat's session, which removes its snapshots and its cursor. */
  async end(chat: string): Promise<void> {
    const session = this.sessions.get(chat);
    if (!session) return;
    this.sessions.delete(chat);
    clearTimeout(session.idle);
    try {
      await this.exec(['session', 'end', await session.id]);
      await this.exec(['session', 'gc', '--ended']);
    } catch (error) {
      console.error('Could not end a computer use session:', error);
    }
  }

  async close(): Promise<void> {
    await Promise.all([...this.sessions.keys()].map((chat) => this.end(chat)));
  }

  private session(chat: string): Session {
    const current = this.sessions.get(chat);
    if (current) return current;
    const session: Session = { id: this.startSession() };
    this.sessions.set(chat, session);
    // A start that failed is tried again by the next call.
    session.id.catch(() => {
      if (this.sessions.get(chat) === session) this.sessions.delete(chat);
    });
    return session;
  }

  // The cursor floats above every window, so over a covered app it would point
  // at whatever covers it. The chat's card shows it there instead.
  private async setUpCursor(
    chat: string,
    session: Session,
    { ref, windowId }: ElementInWindow,
  ): Promise<void> {
    const id = await session.id;
    const isInView = await showsAppOf(windowId, this.middleOf(ref, id)).catch(() => false);
    const { name } = this.cursor(chat);
    const look = this.cursorLook(chat);
    const cursor = isInView ? `${look} ${name}` : undefined;
    if (session.cursor === cursor) return;
    // As a picture, a cursor appears without the program's own greeting.
    const style = [
      ...['--image', join(this.files.cursors, `${look}.png`), '--hotspot', '41.7,34.75'],
      ...['--size', '0.5', '--accent', '#508bff'],
    ];
    const label = [`--label=${name.slice(0, CURSOR_NAME_CHARS)}`, '--max-words', '12'];
    try {
      const change = cursor ? ['enable', ...label, ...style] : ['disable'];
      await this.exec(['cursor-overlay', ...change], { session: id });
      session.cursor = cursor;
    } catch (error) {
      console.error('Could not set up an agent cursor:', error);
    }
  }

  private async startSession(): Promise<string> {
    // A crash leaves its sessions behind. Their cursors stop once the folder is gone.
    this.ready ??= rm(this.home, { recursive: true, force: true });
    await this.ready;
    const started = await this.exec(['session', 'start', '--no-trace']);
    return sessionSchema.parse(started).session_id;
  }

  private async exec(
    args: string[],
    { session, input }: { session?: string; input?: string } = {},
  ): Promise<unknown> {
    const running = execFileAsync(this.files.program, args, {
      env: {
        ...childEnv(),
        AGENT_DESKTOP_HOME: this.home,
        ...(session ? { AGENT_DESKTOP_SESSION: session } : {}),
      },
      timeout: CALL_TIMEOUT_MS,
      maxBuffer: MAX_OUTPUT_BYTES,
    });
    running.child.stdin?.end(input);
    // A command that failed exits non-zero and still answers on stdout.
    const { stdout } = await running.catch((error: unknown) => {
      const answer = (error as ExecFileException).stdout;
      if (answer) return { stdout: answer };
      throw error;
    });
    const response = responseSchema.parse(JSON.parse(stdout));
    if (response.ok) return response.data;
    throw new AgentDesktopError(response.error.code, response.error.message);
  }
}
