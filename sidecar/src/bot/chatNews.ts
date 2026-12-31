import { ownTeammateId, type ServerEvent } from '@droidex/protocol';
import { clip } from '../clipText.js';
import { gateAsk, type ProjectService } from '../projects/ProjectService.js';
import type { SessionManager } from '../SessionManager.js';
import type { BotService, ChatWatchReason } from './BotService.js';
import type { BotRecord } from './botStore.js';
import { BotTimer } from './botTimers.js';

/** How long a chat is left to the user first, and how often Bot hears of their chats at most. */
const ROUND_MS = 5 * 60_000;
/** A chat Bot waits for is told once it has settled, since a queued message can start it again at once. */
const SETTLE_MS = 2_000;
/** How much of what was said a line carries: how it opens, and more of its end, where the questions are. */
const LINE_START_CHARS = 200;
const LINE_END_CHARS = 600;

/** The first turn of the clock after `at` on which Bot hears of the user's chats. */
const roundAfter = (at: number) => (Math.floor(at / ROUND_MS) + 1) * ROUND_MS;

/** What Bot reads of a chat or Project that stopped: `goes-on` when a Project's workers still work, nothing when it does itself or is gone. */
type News = { line: string; asks?: string; hasAgents?: boolean } | 'goes-on' | undefined;

export interface ChatNewsLine {
  /** Its appSessionId, or the Project's id. */
  chat: string;
  line: string;
  isProject: boolean;
  /** Names the questions a Project waits on. */
  asks?: string;
  /** The chat's own agents still work and will start it again, so a watch on it stays. */
  hasAgents?: boolean;
}

/** The user's chats and Projects, as SessionManager provides them. A lead's chat stands for its Project. */
export interface ChatNewsHost {
  /** What Bot follows this chat as. Undefined for its own chats and for a Project's workers. */
  newsId: (appSessionId: string) => string | undefined;
  /** What the id Bot names stands for, unless it is gone, and when a chat last did something. */
  find: (id: string) => { id: string; isProject: boolean; activeAt?: number } | undefined;
  /** When a Project last put something to the user. */
  lastAsked: (projectId: string) => number | undefined;
  /** Whether the user has it before them. */
  isSeen: (id: string) => boolean;
  /** How it stands. With `isAwaited`, how a turn ended is news even while others hear of it too. */
  read: (id: string, isAwaited: boolean) => Promise<News>;
}

/** Whether Bot asked to hear of this chat or Project, or the user handed it to Bot. */
function isWatched({ chatWatches }: Readonly<BotRecord>, id: string): boolean {
  return chatWatches.some(({ chat }) => chat === id);
}

/**
 * Tells Home, a line each, of the user's chats and Projects that stopped or
 * wait for an answer, as the app's own notifications tell the user. Those the
 * user already dealt with are left out, and those that stop around the same
 * time are told together. One that Bot watches is told at once: a chat until it
 * stops with none of its agents at work, a Project until Bot cancels the watch,
 * and either as long as the commitment it is watched for or the user's handover lasts.
 *
 * What is due is kept in memory: news lost to a restart is old news, and what
 * Bot watches is in the store and looked at again.
 */
export class ChatNews {
  private readonly startedAt = Date.now();
  private readonly working = new Set<string>();
  private readonly due = new Map<string, number>();
  /** What each Project asked when Home last heard of it, unless Bot watched or messaged it since. */
  private readonly told = new Map<string, string | undefined>();
  /** The chats told of while their own agents worked, until they start again. */
  private readonly besideAgents = new Set<string>();
  /** The newest question of each Project that was noted. */
  private readonly asked = new Map<string, number>();
  private readonly timer = new BotTimer(() => {
    this.tellDue().catch((error: unknown) => {
      console.error("Bot could not hear of the user's chats", error);
    });
  });

  constructor(
    private readonly service: BotService,
    private readonly host: ChatNewsHost,
  ) {}

  /** At boot, a chat Bot follows may have stopped with DROIDEX. A Project goes on by itself. */
  async resume(): Promise<void> {
    for (const { watchId, chat, heard } of this.service.peek((bot) => [...bot.chatWatches])) {
      const target = this.host.find(chat);
      if (!target) await this.service.cancelWatch(watchId);
      else if (!target.isProject && (heard === undefined || (target.activeAt ?? 0) > heard))
        this.note(target.id);
    }
  }

  stop(): void {
    this.timer.stop();
  }

  observe(event: ServerEvent): void {
    switch (event.type) {
      case 'session.updated': {
        const { appSessionId, streaming } = event.session;
        if (!streaming) this.stopped(appSessionId);
        else if (!this.working.has(appSessionId)) {
          this.working.add(appSessionId);
          this.due.delete(appSessionId);
          this.besideAgents.delete(appSessionId);
        }
        return;
      }
      // One that closes in its turn never reports itself idle.
      case 'session.closed':
        this.stopped(event.appSessionId);
        return;
      case 'question.requested':
        this.note(this.host.newsId(event.question.appSessionId));
        return;
      case 'approval.requested':
      case 'secret.requested':
        this.note(this.host.newsId(event.request.appSessionId));
        return;
      case 'secret.run_requested':
        this.note(this.host.newsId(event.run.appSessionId));
        return;
      case 'secret.connection_requested':
        this.note(this.host.newsId(event.connection.appSessionId));
        return;
      case 'secret.sign_in_requested':
        this.note(this.host.newsId(event.signIn.appSessionId));
        return;
      default:
        return;
    }
  }

  /** A Project was saved. What it newly puts to the user is news; the rest its lead tells. */
  projectChanged(id: string): void {
    const asked = this.host.lastAsked(id);
    if (asked === undefined || asked <= (this.asked.get(id) ?? this.startedAt)) return;
    this.asked.set(id, asked);
    this.note(id);
  }

  /** The user looks at these chats now, so they need no word of them. */
  seen(appSessionIds: readonly string[]): void {
    for (const chat of appSessionIds) {
      const id = this.host.newsId(chat);
      if (id !== undefined && !this.isWatched(id)) this.due.delete(id);
    }
  }

  /** Bot asks to hear at once of a chat or Project, for a commitment until that ends. */
  watch(target: string, watch: ChatWatchReason, requireCurrent: () => void): Promise<string> {
    return this.save(target, (id) => this.service.watchChat(id, watch, requireCurrent));
  }

  /** Bot did something to it and hears what comes of that. What it did stands, even when this cannot be saved. */
  async follow(target: string, reason: string): Promise<void> {
    await this.save(target, (id) => this.service.followChat(id, reason)).catch((error: unknown) => {
      console.error(`Bot could not follow ${target}`, error);
    });
  }

  private async save<T>(target: string, save: (id: string) => Promise<T>): Promise<T> {
    const found = this.host.find(target);
    if (!found) throw new Error('No chat or Project of the user has that id. Use session_list.');
    const saved = await save(found.id);
    this.told.delete(found.id);
    // It may have stopped just now.
    if (this.due.has(found.id)) this.note(found.id);
    return saved;
  }

  private stopped(chat: string): void {
    if (this.working.delete(chat)) this.note(this.host.newsId(chat));
  }

  private note(id: string | undefined): void {
    if (id === undefined) return;
    const now = Date.now();
    const at = this.isWatched(id) ? now + SETTLE_MS : roundAfter(now + ROUND_MS);
    this.noteAt(id, Math.min(at, this.due.get(id) ?? at));
  }

  private noteAt(id: string, at: number): void {
    this.due.set(id, at);
    this.schedule();
  }

  private isWatched(id: string): boolean {
    return this.service.peek((bot) => isWatched(bot, id));
  }

  /** Whether Home is to hear of it now, read again after every wait. */
  private isWanted(id: string): boolean {
    return this.service.peek(
      (bot) =>
        isWatched(bot, id) ||
        (!bot.paused &&
          !bot.watchedChatsOnly &&
          bot.home.settings !== undefined &&
          // Its look is saved as the welcome ends; until then the user has not said yes to it.
          bot.profile.appearance !== undefined &&
          !this.host.isSeen(id)),
    );
  }

  private schedule(): void {
    this.timer.schedule(this.due.size > 0 ? Math.min(...this.due.values()) : undefined);
  }

  private async tellDue(): Promise<void> {
    const now = Date.now();
    const ids = [...this.due].filter(([, at]) => at <= now).map(([id]) => id);
    for (const id of ids) this.due.delete(id);
    this.schedule();
    const read = await Promise.all(ids.map((id) => this.read(id)));
    const news = read.flat().filter(({ chat }) => this.isWanted(chat));
    if (news.length === 0) return;
    for (const { chat, asks, isProject } of news) if (isProject) this.told.set(chat, asks);
    await this.service.tellChatNews(news, now);
  }

  /** What there is to tell of it, if anything. */
  private async read(id: string): Promise<ChatNewsLine[]> {
    if (!this.isWanted(id)) return [];
    // Bot waits for the end of the next turn, whatever goes on beside it.
    const isAwaited = this.isWatched(id) && !this.told.has(id);
    const news = await this.host.read(id, isAwaited);
    if (news === 'goes-on') this.noteAt(id, roundAfter(Date.now()));
    if (news === 'goes-on' || !news) return [];
    if (news.hasAgents) {
      // They may end without waking it, so it is looked at again but told only once.
      this.noteAt(id, roundAfter(Date.now()));
      if (this.besideAgents.has(id)) return [];
      this.besideAgents.add(id);
    } else this.besideAgents.delete(id);
    // A Project's lead stops many times while the same question waits.
    if (news.asks !== undefined && this.told.get(id) === news.asks) return [];
    return [{ chat: id, ...news, isProject: this.host.find(id)?.isProject === true }];
  }
}

export function chatNewsHost(
  manager: SessionManager,
  projects: () => ProjectService | undefined,
  chats: {
    isWorking: (appSessionId: string) => boolean;
    /** How its last turn ended. */
    chatSaid: (appSessionId: string) => Promise<string>;
    /** What a Project's lead last told the user. */
    leadSaid: (appSessionId: string) => Promise<string>;
  },
): ChatNewsHost {
  const leadOf = (id: string) => projects()?.find(id)?.lead.appSessionId;
  const readProject = async (id: string, isAwaited: boolean): Promise<News> => {
    const project = projects()?.find(id);
    if (!project || project.archivedAt !== undefined) return undefined;
    const lead = project.lead.appSessionId;
    const subject = `Project "${project.name}" (${id})`;
    if (project.waiting.length > 0) {
      const words = project.waiting.map(({ kind, text }) =>
        kind === 'gate' ? gateAsk(text) : text,
      );
      const asks = project.waiting.map(({ id }) => id).join();
      return { ...newsLine(subject, 'Needs input', words.join(' / ')), asks };
    }
    if (lead !== undefined && chats.isWorking(lead)) return undefined;
    const hasWorkers = project.tasks.some(({ workers }) =>
      workers.some(({ state }) => state === 'working' || state === 'queued'),
    );
    if (hasWorkers && !isAwaited) return 'goes-on';
    const said = lead === undefined ? '' : await chats.leadSaid(lead);
    return newsLine(subject, hasWorkers ? 'Its workers go on' : 'Its lead stopped', said);
  };
  const readChat = async (id: string, isAwaited: boolean): Promise<News> => {
    const chat = await manager.sidebarRow(id);
    if (!chat || chat.status === 'working') return undefined;
    const { title, status, label, permission, question } = chat;
    const subject = `Chat "${title}" (${id})`;
    if (status === 'ready') {
      const summary = manager.sessionSummary(id);
      const starter = summary?.startedBy;
      const reportsElsewhere = starter?.by === 'chat' && starter.reportBack;
      // What a teammate says in its own conversation goes to whoever wrote to it there.
      if ((reportsElsewhere || ownTeammateId(summary)) && !isAwaited) return undefined;
      // It may wait for an answer beside them, so their work holds nothing back.
      const hasAgents = chats.isWorking(id);
      const state = hasAgents ? 'Its turn ended, its own agents go on' : 'Its turn ended';
      return { ...newsLine(subject, state, await chats.chatSaid(id)), hasAgents };
    }
    // An approval comes first: the chat takes no answer until that is settled.
    if (question && !permission) {
      const asks = question.questions.map((item) => item.question).join(' / ');
      return newsLine(
        subject,
        'It asks the user, who may not see it there. Ask them yourself',
        asks,
      );
    }
    // What it asks to run may hold a secret: Bot reads that in the chat, where it decides to.
    return newsLine(subject, label, permission?.title ?? (await chats.chatSaid(id)));
  };
  const newsId = (chat: string) => {
    if (manager.isBotSession(chat)) return undefined;
    const project = projects()?.projectForSession(chat);
    if (!project) return chat;
    return leadOf(project.id) === chat ? project.id : undefined;
  };
  return {
    newsId,
    find: (target) => {
      const summary = manager.sessionSummary(target);
      const isChat = !!summary && !manager.isChatHidden(target);
      const id = isChat ? newsId(target) : target;
      const project = id === undefined ? undefined : projects()?.find(id);
      if (id === undefined || !(isChat || project) || project?.archivedAt !== undefined)
        return undefined;
      return { id, isProject: project !== undefined, activeAt: summary?.updatedAt };
    },
    lastAsked: (id) => {
      const waiting = projects()?.find(id)?.waiting ?? [];
      return waiting.length > 0
        ? Math.max(...waiting.map(({ createdAt }) => createdAt))
        : undefined;
    },
    isSeen: (id) => manager.isSeen(leadOf(id) ?? id),
    read: (id, isAwaited) =>
      projects()?.find(id) ? readProject(id, isAwaited) : readChat(id, isAwaited),
  };
}

function newsLine(subject: string, state: string, words: string): { line: string } {
  const said = bothEnds(words.replace(/\s+/g, ' ').trim());
  return { line: `${subject}: ${state}${said ? `: "${said}"` : '.'}` };
}

/** What came of it, and what it asks: a long reply opens with the one and ends with the other. */
function bothEnds(text: string): string {
  if (text.length <= LINE_START_CHARS + LINE_END_CHARS) return text;
  return `${clip(text, LINE_START_CHARS)} … ${text.slice(-LINE_END_CHARS)}`;
}
