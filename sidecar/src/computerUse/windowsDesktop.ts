import { randomUUID } from 'node:crypto';
import { parseArgs } from 'node:util';
import { AGENT_CURSORS, type AgentCursorLook } from '@droidex/protocol';
import { z } from 'zod';
import {
  AgentDesktopError,
  appsSchema,
  windowsSchema,
  type AppWindow,
  type Call,
  type RunningApp,
  type Screenshot,
} from './agentDesktop.js';
import type { DesktopBackend } from './desktopBackend.js';
import { windowsInstalledApps } from './installedApps.js';
import { parseKeyChord } from './windowsKeys.js';
import { runPowershell, type PowershellProgram } from './windowsPowershell.js';
import { WINDOWS_ACT_SCRIPT, WINDOWS_READ_SCRIPT } from './windowsUiaScript.js';

const IDLE_MS = 5 * 60_000;
/** Enough for a step that waits for the user while its chat reads on. */
const SNAPSHOTS_KEPT = 20;

const elementSchema = z.object({
  runtimeId: z.array(z.number()),
  hwnd: z.number(),
  bounds: z
    .object({ x: z.number(), y: z.number(), width: z.number(), height: z.number() })
    .nullish(),
  role: z.string().optional(),
  name: z.string().nullish(),
});
const snapshotSchema = z.object({ app: z.string(), refs: z.record(z.string(), elementSchema) });
const screenshotSchema = z.object({ data: z.string(), width: z.number(), height: z.number() });
const windowIdSchema = z.string().regex(/^w-\d+$/);

/** An element as it was read, with the app it has to be in still. */
type Element = z.infer<typeof elementSchema> & { app: string };

interface Session {
  /** Its place among the chats at work, which gives its cursor its look. */
  place: number;
  /** What its refs stand for, by snapshot, the oldest first. */
  snapshots: Map<string, Map<string, Element>>;
  idle?: NodeJS.Timeout;
}

/**
 * Computer use on Windows through UI Automation, one short PowerShell per call.
 * It takes the same commands as agent-desktop and answers them alike, but can
 * promise less: typing, keys, right-clicks, and clicks on an element without a
 * UI Automation pattern need the app in front and use the real keyboard and
 * pointer. See windowsUiaScript.ts for what Windows refuses.
 */
export class WindowsDesktop implements DesktopBackend {
  private readonly sessions = new Map<string, Session>();
  /** There is one foreground window, so the chats take turns. */
  private turn: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly program: PowershellProgram,
    private readonly cursor: (chat: string) => { look: AgentCursorLook },
    private readonly installed = windowsInstalledApps,
  ) {}

  cursorLook(chat: string): AgentCursorLook {
    const { place } = this.session(chat);
    this.keep(chat);
    return AGENT_CURSORS[
      (AGENT_CURSORS.indexOf(this.cursor(chat).look) + place) % AGENT_CURSORS.length
    ];
  }

  async run(chat: string, args: string[], { input }: Call = {}): Promise<unknown> {
    const session = this.session(chat);
    clearTimeout(session.idle);
    const work = this.turn.then(() => {
      // The chat can close while another has its turn.
      if (this.sessions.get(chat) !== session)
        throw new AgentDesktopError('SESSION_ENDED', 'This chat has closed.');
      return this.perform(chat, session, args, input);
    });
    this.turn = work.catch(() => undefined);
    try {
      return await work;
    } finally {
      if (this.sessions.get(chat) === session) this.keep(chat);
    }
  }

  keep(chat: string): void {
    const session = this.sessions.get(chat);
    if (!session) return;
    clearTimeout(session.idle);
    session.idle = setTimeout(() => void this.end(chat), IDLE_MS).unref();
  }

  async listApps(): Promise<RunningApp[]> {
    const { apps } = appsSchema.parse(await this.read({ op: 'list-apps' }));
    return apps.flatMap(({ name, pid, bundle_id: bundleId, presentation }) =>
      bundleId ? [{ name, pid, bundleId, isForeground: presentation === 'foreground' }] : [],
    );
  }

  async windows(bundleId: string): Promise<AppWindow[]> {
    return windowsSchema.parse(await this.read({ op: 'list-windows', app: bundleId }));
  }

  async screenshot(windowId: string, format: 'jpeg' | 'png'): Promise<Screenshot> {
    const request = { op: 'screenshot', windowId: windowIdSchema.parse(windowId), format };
    return screenshotSchema.parse(await this.read(request));
  }

  /** Where an element was when it was read: another look would cost a process per picture. */
  pointInWindow(
    chat: string,
    ref: string,
    { bounds: frame }: AppWindow,
  ): Promise<{ x: number; y: number; look: AgentCursorLook } | null> {
    const session = this.sessions.get(chat);
    const bounds = session && this.element(session, ref)?.bounds;
    if (!bounds || !frame) return Promise.resolve(null);
    const x = (bounds.x + bounds.width / 2 - frame.x) / frame.width;
    const y = (bounds.y + bounds.height / 2 - frame.y) / frame.height;
    const isInside = x >= 0 && x <= 1 && y >= 0 && y <= 1;
    return Promise.resolve(isInside ? { x, y, look: this.cursorLook(chat) } : null);
  }

  end(chat: string): Promise<void> {
    clearTimeout(this.sessions.get(chat)?.idle);
    this.sessions.delete(chat);
    return Promise.resolve();
  }

  async close(): Promise<void> {
    await Promise.all([...this.sessions.keys()].map((chat) => this.end(chat)));
  }

  private session(chat: string): Session {
    const current = this.sessions.get(chat);
    if (current) return current;
    const taken = [...this.sessions.values()].map(({ place }) => place);
    let place = 0;
    while (taken.includes(place)) place += 1;
    const session: Session = { place, snapshots: new Map() };
    this.sessions.set(chat, session);
    return session;
  }

  private async perform(
    chat: string,
    session: Session,
    args: string[],
    input?: string,
  ): Promise<unknown> {
    const { values, positionals } = parseArgs({
      args,
      allowPositionals: true,
      options: {
        app: { type: 'string' },
        'window-id': { type: 'string' },
        root: { type: 'string' },
        surface: { type: 'string' },
        direction: { type: 'string' },
        amount: { type: 'string' },
        compact: { type: 'boolean' },
        stdin: { type: 'boolean' },
      },
    });
    const { app, surface, direction } = values;
    const [op, subject = '', option] = positionals;
    switch (op) {
      case 'snapshot':
        return this.snapshot(session, values.root, {
          app,
          surface,
          windowId: windowIdSchema.optional().parse(values['window-id']),
        });
      case 'launch': {
        const known = (await this.installed(this.program)).find(({ bundleId }) => bundleId === app);
        if (this.sessions.get(chat) !== session)
          throw new AgentDesktopError('SESSION_ENDED', 'This chat has closed.');
        return this.act({ op, app, target: known?.target });
      }
      case 'press':
        return this.act({ op, app, keys: parseKeyChord(subject) });
      case 'click':
      case 'right-click':
      case 'select':
      case 'scroll':
      case 'set-value':
      case 'type':
        return this.act({
          op,
          element: this.required(session, subject),
          text: input ?? option,
          direction,
          amount: values.amount && Number(values.amount),
        });
      default:
        throw new Error(`${op} is no computer use command on Windows.`);
    }
  }

  /** Reads a window, or adds what is inside one element to the snapshot it is from. */
  private async snapshot(
    session: Session,
    root: string | undefined,
    request: Record<string, unknown>,
  ): Promise<unknown> {
    const element = root === undefined ? undefined : this.required(session, root);
    const snapshotId = root?.slice(1).split(':')[0] ?? `s${randomUUID().slice(0, 8)}`;
    const known = session.snapshots.get(snapshotId) ?? new Map<string, Element>();
    const data = await this.read({
      op: 'snapshot',
      ...request,
      element,
      snapshotId,
      lastRef: known.size,
    });
    const { app, refs } = snapshotSchema.parse(data);
    for (const [ref, found] of Object.entries(refs)) known.set(ref, { ...found, app });
    session.snapshots.set(snapshotId, known);
    const [oldest] = session.snapshots.keys();
    if (session.snapshots.size > SNAPSHOTS_KEPT) session.snapshots.delete(oldest);
    return data;
  }

  /** What a ref such as @s1f0:e5 stands for. */
  private element(session: Session, ref: string): Element | undefined {
    const [snapshotId, id] = ref.slice(1).split(':');
    return session.snapshots.get(snapshotId)?.get(id);
  }

  private required(session: Session, ref: string): Element {
    const element = this.element(session, ref);
    if (!element)
      throw new AgentDesktopError('STALE_REF', 'That read is too old. Read the app again.');
    return element;
  }

  private read(request: Record<string, unknown>): Promise<unknown> {
    return runPowershell(this.program, WINDOWS_READ_SCRIPT, request);
  }

  private act(request: Record<string, unknown>): Promise<unknown> {
    return runPowershell(this.program, WINDOWS_ACT_SCRIPT, request);
  }
}
