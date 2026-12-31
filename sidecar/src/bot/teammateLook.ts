import {
  BOT_QUIET_REPLY,
  type BotHomeMessage,
  type ChatOrganization,
  type ServerEvent,
  type SessionSummary,
  type Teammate,
} from '@droidex/protocol';
import type { SessionManager } from '../SessionManager.js';
import { isHidden } from '../sidebar/chatOrganization.js';
import type { TypedHistoryHost } from '../suggestions/typedIn.js';
import type { BotService } from './BotService.js';
import type { BotRecord } from './botStore.js';

const DAY_MS = 24 * 60 * 60 * 1_000;
const TEAMMATE_LOOK_EVERY_MS = 7 * DAY_MS;
const TEAMMATE_DECLINED_TTL_MS = 30 * DAY_MS;
const LOOK_BACK_MS = 14 * DAY_MS;
const MIN_NEW_CHATS = 10;
const MAX_CHATS = 40;

/** An offer the user has neither taken nor turned down. */
export const isOpenOffer = (
  message: BotHomeMessage,
): message is Extract<BotHomeMessage, { kind: 'proposal' }> =>
  message.kind === 'proposal' && message.step !== 'added' && message.step !== 'declined';

export const recentlyDeclined = (bot: Readonly<BotRecord>, now: number) =>
  (bot.teammateLook?.declined ?? []).filter(({ at }) => now - at < TEAMMATE_DECLINED_TTL_MS);

export function isLookDue(bot: Readonly<BotRecord>, now: number): boolean {
  const lastLookAt = bot.teammateLook?.lastLookAt;
  return (
    !bot.paused &&
    bot.home.settings !== undefined &&
    // Its look is saved as the welcome ends; until then the user has not said yes to it.
    bot.profile.appearance !== undefined &&
    !bot.conversation.some(isOpenOffer) &&
    (lastLookAt === undefined || now - lastLookAt >= TEAMMATE_LOOK_EVERY_MS)
  );
}

export interface TeammateLookHost extends TypedHistoryHost {
  chats: () => SessionSummary[];
  organization: (appSessionId: string) => ChatOrganization | undefined;
  isOwnChat: (chat: SessionSummary) => boolean;
  isAutomationRun: (appSessionId: string) => Promise<boolean>;
  mayRead: (cwd: string) => boolean;
  isEnabled: () => boolean;
  teammates: () => readonly Pick<Teammate, 'name' | 'about'>[];
  whenHistoryKnown: () => Promise<void>;
}

export class TeammateLook {
  private stopped = false;
  private looking = false;

  constructor(
    private readonly service: BotService,
    private readonly host: TeammateLookHost,
  ) {}

  stop(): void {
    this.stopped = true;
  }

  observe(event: ServerEvent): void {
    if (
      this.stopped ||
      this.looking ||
      event.type !== 'session.updated' ||
      event.session.streaming ||
      event.session.teammate ||
      event.session.sessionPurpose === 'bot' ||
      !this.host.isEnabled()
    )
      return;

    const now = Date.now();
    if (!this.service.peek((bot) => isLookDue(bot, now)) || !this.host.isOwnChat(event.session))
      return;

    this.looking = true;
    void this.look(now)
      .catch((error: unknown) => {
        console.error('Bot could not look at recent chats for teammates', error);
      })
      .finally(() => {
        this.looking = false;
      });
  }

  private async look(now: number): Promise<void> {
    const { lastLookAt, declined } = this.service.peek((bot) => ({
      lastLookAt: bot.teammateLook?.lastLookAt,
      declined: recentlyDeclined(bot, now).map(({ kind }) => kind),
    }));
    const cutoff = now - LOOK_BACK_MS;
    const isNew = (chat: SessionSummary) => lastLookAt === undefined || chat.createdAt > lastLookAt;
    const candidates = this.host
      .chats()
      .filter((chat) => chat.updatedAt > cutoff && isReadableChat(this.host, chat))
      .sort((left, right) => right.updatedAt - left.updatedAt);
    if (candidates.filter(isNew).length < MIN_NEW_CHATS) return;

    const automationFlags = await Promise.all(
      candidates.map((chat) => this.host.isAutomationRun(chat.appSessionId)),
    );
    if (this.stopped || !this.host.isEnabled()) return;
    const eligible = candidates.filter((_chat, index) => !automationFlags[index]);
    if (eligible.filter(isNew).length < MIN_NEW_CHATS) return;

    const recent = eligible.slice(0, MAX_CHATS).map((chat) => ({
      id: chat.appSessionId,
      day: new Date(chat.updatedAt).toLocaleDateString('en-CA'),
      title: cleanLine(this.host.organization(chat.appSessionId)?.displayTitle ?? chat.title),
    }));
    const note = teammateLookNote(recent, this.host.teammates(), declined);
    await this.service.tellTeammateLook(note, Date.now());
  }
}

/** Whether a chat belongs to the user and may be read for teammate offers, including folderless chats. */
export function isReadableChat(
  host: Pick<TeammateLookHost, 'isOwnChat' | 'organization' | 'mayRead'>,
  chat: SessionSummary,
): boolean {
  return (
    !chat.teammate &&
    chat.sessionPurpose !== 'bot' &&
    host.isOwnChat(chat) &&
    !isHidden(host.organization(chat.appSessionId)) &&
    (chat.workspaceKind === 'none' || !chat.cwd || host.mayRead(chat.cwd))
  );
}

export function teammateLookHost(manager: SessionManager): TeammateLookHost {
  return {
    chats: () => manager.suggestions.chatSource.chats(),
    organization: (id) => manager.suggestions.chatSource.organization(id),
    isOwnChat: (chat) => manager.suggestions.chatSource.isOwnChat(chat),
    isAutomationRun: (id) => manager.suggestions.chatSource.isAutomationRun(id),
    mayRead: (cwd) => manager.suggestions.mayRead(cwd),
    isEnabled: () => manager.suggestions.suggestTeammates,
    teammates: () => manager.teammates.list(),
    whenHistoryKnown: () => manager.suggestions.chatSource.whenHistoryKnown(),
    history: () => manager.suggestions.chatSource.history(),
    liveSessionFile: (id) => manager.suggestions.chatSource.liveSessionFile(id),
  };
}

function teammateLookNote(
  chats: readonly { id: string; day: string; title: string }[],
  teammates: readonly Pick<Teammate, 'name' | 'about'>[],
  declined: readonly string[],
): string {
  const chatLines = chats.map(
    ({ day, title, id }) => `- ${day} | "${title || '(untitled)'}" (${id})`,
  );
  const teammateLines =
    teammates.length === 0
      ? ['Saved teammates: none.']
      : [
          'Saved teammates:',
          ...teammates.map(({ name, about }) => {
            const line = cleanLine(about);
            return line ? `- ${name}: ${line}` : `- ${name}`;
          }),
        ];
  const declinedLines =
    declined.length === 0
      ? ['Turned down in the last 30 days: none.']
      : [
          'Turned down in the last 30 days (do not offer again):',
          ...declined.map((kind) => `- ${cleanLine(kind)}`),
        ];
  const firstOffer =
    teammates.length === 0
      ? ' The user has never had a teammate yet, so the sentence before the offer also says in plain words what one is: an agent with one job and its own memory that they can tag by name in any chat.'
      : '';
  return [
    "Recent chats of the user's own (last 14 days, newest first, titles only):",
    ...chatLines,
    '',
    ...teammateLines,
    '',
    ...declinedLines,
    '',
    `Judge from these titles alone (do not read any chat) whether one kind of work comes back at least three times and a new teammate not listed above would really help. If one stands out, write one or two plain sentences saying why it would help, call teammate_save with those chat ids, and reply with ${BOT_QUIET_REPLY} alone; otherwise reply with ${BOT_QUIET_REPLY} alone.${firstOffer}`,
  ].join('\n');
}

export function cleanLine(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}
