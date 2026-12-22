import { execFile, type ExecFileException } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { z } from 'zod';
import { childEnv } from '../childEnv.js';

const execFileAsync = promisify(execFile);
const IDLE_MS = 5 * 60_000;
const CALL_TIMEOUT_MS = 60_000;
const CURSOR_NAME_CHARS = 60;
const MAX_OUTPUT_BYTES = 32 * 1024 * 1024;
/** The long edge of a screenshot, the size models read without rescaling it. */
const SCREENSHOT_EDGE_PX = 1568;

const responseSchema = z.union([
  z.object({ ok: z.literal(true), data: z.unknown() }),
  z.object({
    ok: z.literal(false),
    error: z.object({ code: z.string(), message: z.string() }),
  }),
]);
const screenshotSchema = z.object({
  width: z.number().positive(),
  height: z.number().positive(),
});
const sessionSchema = z.object({ session_id: z.string() });
const rectSchema = z.object({
  x: z.number(),
  y: z.number(),
  width: z.number().positive(),
  height: z.number().positive(),
});
const boundsSchema = z.object({ value: rectSchema });
const windowsSchema = z.array(z.object({ id: z.string(), bounds: rectSchema.nullish() }));
const appsSchema = z.object({
  apps: z.array(
    z.object({
      name: z.string(),
      pid: z.number(),
      bundle_id: z.string().nullish(),
      presentation: z.string().nullish(),
    }),
  ),
});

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

/** An app's window, or the one it has in front when no window is named. */
interface AppWindow {
  bundleId: string;
  windowId?: string | undefined;
}

interface Screenshot {
  data: string;
  width: number;
  height: number;
}

interface Session {
  id: Promise<string>;
  /** What its cursor says now. */
  cursorName?: string;
  idle?: NodeJS.Timeout;
}

/**
 * Runs the bundled agent-desktop, one short process per call. What outlives a
 * call is a chat's session: its snapshots on disk and the small process that
 * draws the agent's cursor. It starts with the chat's first call and ends once
 * the chat has been idle or closes.
 */
export class AgentDesktop {
  private readonly sessions = new Map<string, Session>();
  private ready?: Promise<void>;

  constructor(
    private readonly binary: string,
    private readonly home: string,
    private readonly cursorName: (chat: string) => string,
  ) {}

  /** Runs one command for a chat. Text goes in through `input`, never as an argument other programs can list. */
  async run(chat: string, args: string[], input?: string): Promise<unknown> {
    const session = this.session(chat);
    clearTimeout(session.idle);
    try {
      const id = await session.id;
      await this.nameCursor(chat, session);
      return await this.exec(args, { session: id, input });
    } finally {
      // Calls can overlap: only the last one to finish starts the wait.
      clearTimeout(session.idle);
      if (this.sessions.get(chat) === session)
        session.idle = setTimeout(() => void this.end(chat), IDLE_MS).unref();
    }
  }

  /** The running apps. Needs no session and no macOS permission. */
  async listApps(): Promise<RunningApp[]> {
    const { apps } = appsSchema.parse(await this.exec(['list-apps']));
    return apps.flatMap(({ name, pid, bundle_id: bundleId, presentation }) =>
      bundleId ? [{ name, pid, bundleId, isForeground: presentation === 'foreground' }] : [],
    );
  }

  /** A JPEG of an app's window, in base64. Needs no session, so it shows no cursor. */
  async screenshot({ bundleId, windowId }: AppWindow): Promise<Screenshot> {
    const file = join(this.home, `${randomUUID()}.png`);
    try {
      const target = windowId ? ['--window-id', windowId] : ['--app', bundleId];
      const shot = await this.exec(['screenshot', ...target, file]);
      const { width, height } = screenshotSchema.parse(shot);
      await execFileAsync('/usr/bin/sips', [
        ...['-s', 'format', 'jpeg', '-s', 'formatOptions', '80'],
        ...['-Z', String(Math.min(SCREENSHOT_EDGE_PX, Math.max(width, height)))],
        ...[file, '--out', file],
      ]);
      return { data: await readFile(file, 'base64'), width, height };
    } finally {
      await rm(file, { force: true });
    }
  }

  /** The middle of an element now, as a share of its window's width and height. */
  async pointInWindow(
    chat: string,
    ref: string,
    { bundleId, windowId }: AppWindow,
  ): Promise<{ x: number; y: number } | null> {
    const session = await this.sessions.get(chat)?.id;
    if (!session) return null;
    const [element, windows] = await Promise.all([
      this.exec(['get', ref, '--property', 'bounds'], { session }),
      this.exec(['list-windows', '--app', bundleId]),
    ]);
    const { value } = boundsSchema.parse(element);
    const frame = windowsSchema.parse(windows).find(({ id }) => id === windowId)?.bounds;
    if (!frame) return null;
    const x = (value.x + value.width / 2 - frame.x) / frame.width;
    const y = (value.y + value.height / 2 - frame.y) / frame.height;
    return x >= 0 && x <= 1 && y >= 0 && y <= 1 ? { x, y } : null;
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

  private async nameCursor(chat: string, session: Session): Promise<void> {
    const name = this.cursorName(chat);
    if (session.cursorName === name) return;
    const label = [`--label=${name.slice(0, CURSOR_NAME_CHARS)}`, '--max-words', '12'];
    try {
      await this.exec(['cursor-overlay', 'enable', ...label], { session: await session.id });
      session.cursorName = name;
    } catch (error) {
      console.error('Could not name an agent cursor:', error);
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
    const running = execFileAsync(this.binary, args, {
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
