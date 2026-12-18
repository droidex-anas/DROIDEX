import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { SESSION_ACTIVITY_STATUSES, SIDEBAR_ROW_LIMITS } from '@droidex/protocol';
import type { ServerEvent, SidebarRequest, SidebarResult, SidebarRow } from '@droidex/protocol';

export const SIDEBAR_REQUEST_TIMEOUT_MS = 3_000;
const MAX_WAITING = 16;

const UNREADABLE = 'The DROIDEX window sent an answer this build cannot read.';
const WINDOW_CLOSED =
  "DROIDEX's window is closed, so its chats can't be listed or reached. Ask the user to open it.";

const appSessionId = z.string().min(1).max(200);
const epochMs = z.number().finite().nonnegative();

const rowSchema = z.object({
  appSessionId,
  title: z.string().max(SIDEBAR_ROW_LIMITS.title),
  status: z.enum(SESSION_ACTIVITY_STATUSES),
  label: z.string().min(1).max(SIDEBAR_ROW_LIMITS.title),
  unread: z.boolean(),
  onScreen: z.literal(true).optional(),
  pinned: z.literal(true).optional(),
  settledAt: epochMs.optional(),
  prDone: z.literal(true).optional(),
  permission: z
    .object({
      title: z.string().max(SIDEBAR_ROW_LIMITS.title),
      detail: z.string().max(SIDEBAR_ROW_LIMITS.permissionDetail),
    })
    .optional(),
  question: z
    .object({
      requestId: z.string().min(1).max(200),
      questions: z
        .array(
          z.object({
            index: z.number().int().nonnegative(),
            question: z.string().max(SIDEBAR_ROW_LIMITS.questionText),
            options: z
              .array(z.object({ label: z.string().max(SIDEBAR_ROW_LIMITS.optionText) }))
              .max(SIDEBAR_ROW_LIMITS.options),
          }),
        )
        .max(SIDEBAR_ROW_LIMITS.questions),
    })
    .optional(),
}) satisfies z.ZodType<SidebarRow>;

const resultSchema = z.object({
  requestId: z.string(),
  kind: z.literal('rows'),
  rows: z.array(rowSchema).max(SIDEBAR_ROW_LIMITS.rows),
  workspaceFolders: z.array(z.string()).max(SIDEBAR_ROW_LIMITS.rows),
  hidden: z.array(appSessionId).max(SIDEBAR_ROW_LIMITS.rows).optional(),
}) satisfies z.ZodType<SidebarResult>;

interface WaitingRequest {
  resolve: (result: SidebarResult) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

/** Asks the window what only it knows about the chats in its sidebar, and
    waits a bounded time for its answer. The first answer to a request wins. */
export class SidebarRequests {
  private readonly waiting = new Map<string, WaitingRequest>();
  private closed = false;

  constructor(
    private readonly emit: (event: ServerEvent) => void,
    private readonly windowOpen: () => boolean,
  ) {}

  /** The chats the sidebar shows, or those of these ids that it shows, and
      those of these ids it knows but hides. */
  async rows(appSessionIds?: string[]) {
    const result = await this.ask(
      { kind: 'rows', ...(appSessionIds ? { appSessionIds } : {}) },
      'The DROIDEX window did not answer, so archived and deleted chats could not be left out. Try again in a moment.',
    );
    return {
      rows: result.rows,
      hidden: result.hidden ?? [],
      workspaceFolders: result.workspaceFolders,
    };
  }

  /** A window's answer. One for a request that is no longer waiting (late,
      repeated or unknown) is ignored: the first answer already counted. */
  answer(result: unknown): void {
    const addressed = z.object({ requestId: z.string() }).safeParse(result);
    if (!addressed.success) return;
    const request = this.waiting.get(addressed.data.requestId);
    if (!request) return;
    this.stopWaiting(addressed.data.requestId, request);
    const parsed = resultSchema.safeParse(result);
    if (parsed.success) request.resolve(parsed.data);
    else request.reject(new Error(UNREADABLE));
  }

  close(): void {
    this.closed = true;
    for (const [requestId, request] of this.waiting) {
      this.stopWaiting(requestId, request);
      request.reject(new Error('DROIDEX is shutting down.'));
    }
  }

  private ask(query: SidebarRequest['query'], silence: string): Promise<SidebarResult> {
    if (this.closed) return Promise.reject(new Error('DROIDEX is shutting down.'));
    if (!this.windowOpen()) return Promise.reject(new Error(WINDOW_CLOSED));
    if (this.waiting.size >= MAX_WAITING)
      return Promise.reject(
        new Error('Too many sidebar requests are waiting; try again in a moment.'),
      );
    const requestId = randomUUID();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiting.delete(requestId);
        reject(new Error(silence));
      }, SIDEBAR_REQUEST_TIMEOUT_MS);
      this.waiting.set(requestId, { resolve, reject, timer });
      const expiresAt = Date.now() + SIDEBAR_REQUEST_TIMEOUT_MS;
      this.emit({ type: 'sidebar.request', request: { requestId, expiresAt, query } });
    });
  }

  private stopWaiting(requestId: string, request: WaitingRequest): void {
    clearTimeout(request.timer);
    this.waiting.delete(requestId);
  }
}
