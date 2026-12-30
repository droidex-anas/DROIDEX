import { readFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import {
  MAX_CHAT_TITLE_LENGTH,
  nestingLoops,
  type ChatOrganization,
  type ChatOrganizationChange,
  type ChatOrganizationMap,
  type ClientCommand,
  type ServerEvent,
} from '@droidex/protocol';
import { droidexHistoryDir } from '../droidexPaths.js';
import { errMsg } from '../errors.js';
import { writeFileAtomically } from '../projects/atomicWrite.js';

const appSessionId = z.string().min(1).max(256);
const timestamp = z.number().finite();
const organizationSchema = z
  .object({
    displayTitle: z.string().trim().min(1).max(MAX_CHAT_TITLE_LENGTH).optional(),
    pinnedAt: timestamp.optional(),
    archivedAt: timestamp.optional(),
    deletedAt: timestamp.optional(),
    nestedUnder: appSessionId.nullable().optional(),
  })
  .strict();
const mapSchema = z.record(appSessionId, organizationSchema);
const fileSchema = z.object({
  imported: z.boolean(),
  chats: mapSchema,
  // Beside the chats: v1.8.4 and older refuse the whole file over a chat field
  // they do not know, and drop a key out here.
  nested: z.record(appSessionId, appSessionId.nullable()).default({}),
  workspaces: z.array(z.string()).default([]),
  outsideDroidNoticeShown: z.boolean().optional(),
});

export const chatsCommandSchema = z.discriminatedUnion('type', [
  z
    .object({
      type: z.literal('chats.organize'),
      appSessionId,
      change: z.union([
        z.object({ kind: z.literal('rename'), title: z.string().max(10_000) }).strict(),
        z.object({ kind: z.literal('nest'), under: appSessionId.nullable() }).strict(),
        z.object({ kind: z.enum(['pin', 'unpin', 'archive', 'restore', 'delete']) }).strict(),
      ]),
    })
    .strict(),
  // Checked chat by chat on import, so one bad old record does not block the rest.
  z.object({ type: z.literal('chats.import'), chats: z.record(z.string(), z.unknown()) }).strict(),
]);

type ChatOrganizationEvent = Extract<ServerEvent, { type: 'chats.organization' }>;

export function isHidden(chat: ChatOrganization | undefined): boolean {
  return chat?.archivedAt !== undefined || chat?.deletedAt !== undefined;
}

/**
 * How the user organizes their chats: names, pins, nesting, archived and deleted, and
 * the folders open in the sidebar. The sidecar is its one owner, so the
 * session tools read it with no window open. Windows render the
 * `chats.organization` broadcast and send changes back.
 */
export class ChatOrganizationStore {
  private chats: ChatOrganizationMap = {};
  private openWorkspaces: string[] = [];
  /** Whether a window's older localStorage copy has been taken in. */
  private imported = false;
  private outsideDroidNoticeShown = false;
  private loaded = false;
  private writes: Promise<void> = Promise.resolve();

  constructor(
    private readonly broadcast: (event: ChatOrganizationEvent) => void,
    private readonly starterOf: (appSessionId: string) => string | undefined,
    private readonly file = join(droidexHistoryDir(), 'chat-organization.json'),
  ) {}

  get(appSessionId: string): ChatOrganization | undefined {
    this.load();
    return Object.hasOwn(this.chats, appSessionId) ? this.chats[appSessionId] : undefined;
  }

  event(): ChatOrganizationEvent {
    this.load();
    return { type: 'chats.organization', chats: this.chats, imported: this.imported };
  }

  /** Chat IDs the user pinned or renamed (and did not delete). */
  organizedAppSessionIds(): string[] {
    this.load();
    return Object.entries(this.chats)
      .filter(
        ([, chat]) =>
          chat.deletedAt === undefined &&
          (chat.pinnedAt !== undefined || chat.displayTitle !== undefined),
      )
      .map(([id]) => id);
  }

  isOutsideDroidNoticeShown(): boolean {
    this.load();
    return this.outsideDroidNoticeShown;
  }

  markOutsideDroidNoticeShown(): void {
    this.load();
    if (this.outsideDroidNoticeShown) return;
    this.outsideDroidNoticeShown = true;
    this.write();
  }

  workspaces(): string[] {
    this.load();
    return this.openWorkspaces;
  }

  /** Keeps the sidebar's folders, which only the window changes. */
  rememberWorkspaces(cwds: string[]): void {
    this.load();
    if (JSON.stringify(cwds) === JSON.stringify(this.openWorkspaces)) return;
    this.openWorkspaces = [...cwds];
    this.write();
  }

  /** Applies a change; false when it changed nothing. */
  organize(appSessionId: string, change: ChatOrganizationChange, now = Date.now()): boolean {
    if (
      change.kind === 'nest' &&
      change.under !== null &&
      nestingLoops(appSessionId, change.under, (id) => this.get(id), this.starterOf)
    )
      return false;
    const current = this.get(appSessionId) ?? {};
    const next = changed(current, change, now);
    if (!next) return false;
    // A chat with nothing left to keep leaves the map.
    this.chats = Object.fromEntries(
      Object.entries({ ...this.chats, [appSessionId]: next }).filter(
        ([, chat]) => Object.keys(chat).length > 0,
      ),
    );
    this.save();
    return true;
  }

  /**
   * The one-time move of a window's saved organization. A field the sidecar
   * already has wins; a record it cannot read is left behind.
   */
  import(chats: Record<string, unknown>): void {
    this.load();
    if (this.imported) return;
    const merged = { ...this.chats };
    for (const [id, saved] of Object.entries(chats)) {
      const chat = organizationSchema.safeParse(saved);
      if (!appSessionId.safeParse(id).success || !chat.success) continue;
      const both = { ...chat.data, ...merged[id] };
      merged[id] = isHidden(both) ? without(both, 'pinnedAt') : both;
    }
    this.chats = merged;
    this.imported = true;
    this.save();
  }

  handle(command: Extract<ClientCommand, { type: 'chats.organize' | 'chats.import' }>): void {
    if (command.type === 'chats.import') this.import(command.chats);
    else this.organize(command.appSessionId, command.change);
  }

  /** Resolves once every queued write has settled. */
  flush(): Promise<void> {
    return this.writes;
  }

  private load(): void {
    if (this.loaded) return;
    this.loaded = true;
    try {
      const file = fileSchema.parse(JSON.parse(readFileSync(this.file, 'utf8')));
      ({ chats: this.chats, imported: this.imported, workspaces: this.openWorkspaces } = file);
      for (const [id, nestedUnder] of Object.entries(file.nested))
        this.chats[id] = { ...this.chats[id], nestedUnder };
      this.outsideDroidNoticeShown = file.outsideDroidNoticeShown === true;
    } catch (error) {
      // Missing on first run. Otherwise set aside rather than overwritten, and
      // with `imported` false the window's own saved copy refills what it can.
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
      const aside = `${this.file}.unreadable-${String(Date.now())}`;
      try {
        renameSync(this.file, aside);
        console.error(`Chat organization was unreadable and moved to ${aside}: ${errMsg(error)}`);
      } catch {
        console.error(`Could not read chat organization: ${errMsg(error)}`);
      }
    }
  }

  private save(): void {
    this.write();
    this.broadcast(this.event());
  }

  private write(): void {
    const { imported, openWorkspaces: workspaces, outsideDroidNoticeShown } = this;
    const chats: ChatOrganizationMap = {};
    const nested: Record<string, string | null> = {};
    for (const [id, { nestedUnder, ...chat }] of Object.entries(this.chats)) {
      chats[id] = chat;
      if (nestedUnder !== undefined) nested[id] = nestedUnder;
    }
    const payload = `${JSON.stringify({
      imported,
      chats,
      nested,
      workspaces,
      ...(outsideDroidNoticeShown ? { outsideDroidNoticeShown: true } : {}),
    })}\n`;
    this.writes = this.writes
      .then(() => writeFileAtomically(this.file, payload))
      .catch((error: unknown) => {
        console.error(`Could not save chat organization: ${errMsg(error)}`);
      });
  }
}

function without(chat: ChatOrganization, key: keyof ChatOrganization): ChatOrganization {
  return Object.fromEntries(Object.entries(chat).filter(([name]) => name !== key));
}

function changed(
  chat: ChatOrganization,
  change: ChatOrganizationChange,
  now: number,
): ChatOrganization | null {
  switch (change.kind) {
    case 'rename': {
      const title = change.title.trim().slice(0, MAX_CHAT_TITLE_LENGTH);
      if ((chat.displayTitle ?? '') === title) return null;
      return title ? { ...chat, displayTitle: title } : without(chat, 'displayTitle');
    }
    case 'nest':
      return chat.nestedUnder === change.under ? null : { ...chat, nestedUnder: change.under };
    // Only a chat the sidebar shows can be pinned.
    case 'pin':
      return isHidden(chat) || chat.pinnedAt !== undefined ? null : { ...chat, pinnedAt: now };
    case 'unpin':
      return chat.pinnedAt === undefined ? null : without(chat, 'pinnedAt');
    // A hidden chat leaves Pinned too.
    case 'archive':
      return chat.archivedAt === undefined
        ? { ...without(chat, 'pinnedAt'), archivedAt: now }
        : null;
    case 'restore':
      return chat.archivedAt === undefined ? null : without(chat, 'archivedAt');
    case 'delete':
      return chat.deletedAt === undefined ? { ...without(chat, 'pinnedAt'), deletedAt: now } : null;
  }
}
