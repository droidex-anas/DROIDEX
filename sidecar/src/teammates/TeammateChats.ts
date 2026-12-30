import { isDeepStrictEqual } from 'node:util';
import {
  continuesIn,
  chatStarter,
  ownChats,
  teammateOf,
  type Autonomy,
  type ChatOrganization,
  type ProviderKind,
  type ServerEvent,
  type SessionSummary,
  type Teammate,
  type TeammatesCommand,
  type TranscriptEvent,
} from '@droidex/protocol';
import type { SessionCreateCommand } from '../SessionLifecycle.js';
import type { SessionSummaryPatch } from '../SessionRegistry.js';
import { errMsg } from '../errors.js';
import type { HarnessLimits } from '../providers/harnessLimits.js';
import { DEFAULT_PROVIDER } from '../providers/providerKind.js';
import type { ProviderModelSettings } from '../providers/session.js';
import { isHidden } from '../sidebar/chatOrganization.js';
import { transcriptEnding } from '../sidebar/transcriptEnding.js';
import { teammateSettings, type ChatCatalogs } from '../sidebar/chatSettings.js';
import { PRESETS } from './presets.js';
import type { TeammateStore } from './TeammateStore.js';

const REPLY_TAIL_EVENTS = 200;

type ErrorPayload = Omit<Extract<ServerEvent, { type: 'error' }>, 'type'>;

export interface TeammateChatsHost extends ChatCatalogs {
  whenChatsKnown(): Promise<void>;
  listChats(): readonly SessionSummary[];
  chat(appSessionId: string): SessionSummary | undefined;
  organization(appSessionId: string): ChatOrganization | undefined;
  limits(): Pick<HarnessLimits, 'read'>;
  transcriptPage(
    appSessionId: string,
    options: { limit: number; fullText: true },
  ): Promise<{ events: TranscriptEvent[] }>;
  startChat(command: SessionCreateCommand): Promise<void>;
  restartBeforeNextTurn(appSessionId: string): void;
  setAutonomy(appSessionId: string, autonomy: Autonomy): Promise<void>;
  updateModel(appSessionId: string, settings: ProviderModelSettings): Promise<boolean>;
  patchChat(appSessionId: string, patch: SessionSummaryPatch): void;
  deleteChat(appSessionId: string): Promise<void>;
  emit(event: ServerEvent): void;
  emitError(error: ErrorPayload): void;
}

/** The newest turn's answer that says something, so a stopped turn hides no earlier one. */
function lastAnswer(events: readonly TranscriptEvent[]): string | undefined {
  let end = events.length;
  while (end > 0) {
    const { reply } = transcriptEnding(events.slice(0, end));
    if (reply.trim()) return reply;
    end = events.findLastIndex(
      ({ role, author, steered }, index) =>
        index < end && role === 'primary' && author === 'user' && !steered,
    );
  }
  return undefined;
}

/** Owns the Teammates page commands, own-conversation creation, and live sync. */
export class TeammateChats {
  private readonly creating = new Set<string>();

  constructor(
    private readonly store: TeammateStore,
    private readonly host: TeammateChatsHost,
  ) {}

  async handle(cmd: TeammatesCommand): Promise<void> {
    // A window never takes a saved conversation for one that does not exist.
    await this.host.whenChatsKnown();
    switch (cmd.type) {
      case 'teammates.list':
        this.sendItems();
        return;
      case 'teammates.readReply':
        await this.readReply(cmd.appSessionId);
        return;
      case 'teammates.choose':
        await this.choose(cmd.id);
        return;
      case 'teammates.save':
        await this.save(cmd.teammate, cmd.requestId);
        return;
      case 'teammates.reset': {
        const preset = PRESETS.find(({ id }) => id === this.store.byId(cmd.id)?.preset);
        if (!preset) throw new Error('Only a teammate DROIDEX came with can be reset.');
        await this.save(preset, cmd.requestId);
        return;
      }
      case 'teammates.remove':
        await this.store.remove(cmd.id);
        this.sendItems(cmd.requestId);
        await this.deleteOwnChats(cmd.id);
    }
  }

  async create(cmd: SessionCreateCommand, teammateId: string): Promise<void> {
    if (this.creating.has(teammateId)) {
      this.failCreate(cmd.clientRef, 'This teammate is already opening its conversation.');
      return;
    }
    this.creating.add(teammateId);
    try {
      await this.host.whenChatsKnown();
      const teammate = this.store.byId(teammateId);
      if (!teammate) {
        this.failCreate(cmd.clientRef, 'That teammate no longer exists.');
        return;
      }
      const existing = this.newestOwnChat(teammateId);
      if (existing && continuesIn(teammate, existing)) {
        this.failCreate(cmd.clientRef, `${teammate.name} already has a conversation.`);
        return;
      }
      const settings = await this.settings(teammate, cmd.goal, cmd.provider);
      await this.host.startChat({
        ...cmd,
        ...settings,
        teammate: { id: teammate.id, name: teammate.name, look: teammate.look, own: true },
      });
      if (!this.store.byId(teammateId)) await this.deleteOwnChats(teammateId);
    } catch (error) {
      this.failCreate(cmd.clientRef, errMsg(error));
    } finally {
      this.creating.delete(teammateId);
    }
  }

  turnEnded(summary: SessionSummary, reply: string, failure: string | undefined): void {
    if (!teammateOf(summary) || failure || !reply.trim()) return;
    this.host.emit({
      type: 'teammates.reply',
      appSessionId: summary.appSessionId,
      text: reply,
    });
  }

  private settings(teammate: Teammate, prompt: string, provider: ProviderKind = DEFAULT_PROVIDER) {
    return teammateSettings(
      teammate,
      { autonomy: teammate.autonomy, folder: '', harness: { provider } },
      { title: teammate.name, prompt },
      this.host,
      this.host.limits(),
    );
  }

  private async choose(id: string): Promise<void> {
    const teammate = this.store.byId(id);
    if (!teammate) return;
    // With nothing to run on, the page says Auto and its first message gets the reason.
    const chosen = await this.settings(teammate, '').catch(() => undefined);
    if (!chosen) return;
    const { provider, droidProfile, modelId, reasoningEffort } = chosen;
    this.host.emit({
      type: 'teammates.choice',
      id,
      provider,
      droidProfile,
      modelId,
      reasoningEffort,
    });
  }

  private failCreate(clientRef: string, message: string): void {
    this.host.emitError({ code: 'session.create_failed', clientRef, message });
  }

  private sendItems(requestId?: string): void {
    this.host.emit({
      type: 'teammates.items',
      teammates: [...this.store.list()],
      ...(requestId ? { requestId } : {}),
    });
  }

  private newestOwnChat(teammateId: string): SessionSummary | undefined {
    const visible = this.host
      .listChats()
      .filter((chat) => !isHidden(this.host.organization(chat.appSessionId)));
    return ownChats(visible, teammateId).at(-1);
  }

  private async deleteOwnChats(teammateId: string): Promise<void> {
    const active = this.host
      .listChats()
      .filter((chat) => this.host.organization(chat.appSessionId)?.deletedAt === undefined);
    for (const { appSessionId: own } of ownChats(active, teammateId)) {
      await this.host.deleteChat(own);
      // Only that conversation led to the chats it started.
      for (const chat of active)
        if (chatStarter(chat) === own) await this.host.deleteChat(chat.appSessionId);
    }
  }

  private async readReply(appSessionId: string): Promise<void> {
    const chat = this.host.chat(appSessionId);
    if (!chat || !teammateOf(chat)) return;
    const { events } = await this.host.transcriptPage(chat.appSessionId, {
      limit: REPLY_TAIL_EVENTS,
      fullText: true,
    });
    // Empty says it was read and holds no answer, as a chat stopped early does.
    this.host.emit({ type: 'teammates.reply', appSessionId, text: lastAnswer(events) ?? '' });
  }

  private async save(wanted: Teammate, requestId: string): Promise<void> {
    const previous = this.store.byId(wanted.id);
    const saved = await this.store.save(wanted);
    this.sendItems(requestId);
    if (!previous) return;
    const { id, name, look, instructions, autonomy, ai } = saved;
    if (previous.name !== name || !isDeepStrictEqual(previous.look, look))
      for (const { appSessionId, teammate } of this.host.listChats())
        if (teammate?.id === id)
          this.host.patchChat(appSessionId, {
            teammate: { ...teammate, name, look },
            ...(teammate.own ? { title: name } : {}),
          });

    const chat = this.newestOwnChat(id);
    if (!chat || !continuesIn(saved, chat)) return;
    const { appSessionId } = chat;
    if (previous.instructions !== instructions) this.host.restartBeforeNextTurn(appSessionId);
    if (previous.autonomy !== autonomy) await this.host.setAutonomy(appSessionId, autonomy);
    if (ai.use === 'picked' && !isDeepStrictEqual(previous.ai, ai))
      await this.host.updateModel(appSessionId, {
        modelId: ai.model ?? null,
        reasoningEffort: ai.effort ?? null,
      });
  }
}
