import { isDeepStrictEqual } from 'node:util';
import {
  continuesIn,
  chatStarter,
  newTeammate,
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
import type { LiveSession, SessionCreateCommand } from '../SessionLifecycle.js';
import type { SessionSummaryPatch } from '../SessionRegistry.js';
import { branchConversation, BRANCH_CONTEXT_EVENTS, formatBranchPrompt } from '../branchPrompt.js';
import { errMsg } from '../errors.js';
import type { LibraryMemory } from '../library/LibraryMemory.js';
import { isSlashCommand } from '../providers/catalog.js';
import type { HarnessLimits } from '../providers/harnessLimits.js';
import { DEFAULT_PROVIDER } from '../providers/providerKind.js';
import type { ProviderModelSettings } from '../providers/session.js';
import { isHidden } from '../sidebar/chatOrganization.js';
import { transcriptEnding } from '../sidebar/transcriptEnding.js';
import { chatSettings, teammateSettings, type ChatCatalogs } from '../sidebar/chatSettings.js';
import { PRESETS } from './presets.js';
import type { TeammateSaveInput } from './teammateTools.js';
import type { TeammateStore } from './TeammateStore.js';

const REPLY_TAIL_EVENTS = 200;

type Memory = Pick<
  LibraryMemory,
  'teammateEntries' | 'teammateLines' | 'removeTeammate' | 'update' | 'delete'
>;
type ErrorPayload = Omit<Extract<ServerEvent, { type: 'error' }>, 'type'>;

export interface TeammateChatsHost extends ChatCatalogs {
  whenChatsKnown(): Promise<void>;
  listChats(): readonly SessionSummary[];
  chat(appSessionId: string): SessionSummary | undefined;
  organization(appSessionId: string): ChatOrganization | undefined;
  limits(): Pick<HarnessLimits, 'read'>;
  isAutoFixTurn(appSessionId: string): boolean;
  transcriptPage(
    appSessionId: string,
    options: { limit: number; fullText: true },
  ): Promise<{ events: TranscriptEvent[] }>;
  startChat(command: SessionCreateCommand): Promise<void>;
  liveChat(appSessionId: string): Pick<LiveSession, 'restartBeforeNextTurn'> | undefined;
  memory(): Memory | undefined;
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
      case 'teammates.readMemory':
        this.sendMemory(cmd.id);
        return;
      case 'teammates.editMemory':
        this.editMemory(cmd.id, cmd.lineId, cmd.text);
        this.sendMemory(cmd.id, cmd.requestId);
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
        this.host.memory()?.removeTeammate(cmd.id);
        this.sendItems(cmd.requestId);
        await this.deleteOwnChats(cmd.id);
    }
  }

  /** What a teammate's chat is told each time it opens. A job hears only of what holds in its folder. */
  guidance({ teammate }: Pick<SessionSummary, 'teammate'>, cwd: string | undefined) {
    if (!teammate) return undefined;
    const { id, own } = teammate;
    const memory = this.host.memory()?.teammateLines(id, own ? undefined : cwd);
    return this.store.instructionsFor(id, own, memory);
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
      const conversation = this.conversation(teammateId);
      const existing = conversation.at(-1);
      if (existing && continuesIn(teammate, existing)) {
        this.failCreate(cmd.clientRef, `${teammate.name} already has a conversation.`);
        return;
      }
      const settings = await this.settings(
        teammate,
        { title: teammate.name, prompt: cmd.goal },
        cmd.provider,
      );
      await this.host.startChat({
        ...cmd,
        ...settings,
        prompt: await this.handedOver(cmd.goal, conversation),
        teammate: { id: teammate.id, name: teammate.name, look: teammate.look, own: true },
      });
      if (!this.store.byId(teammateId)) await this.deleteOwnChats(teammateId);
    } catch (error) {
      this.failCreate(cmd.clientRef, errMsg(error));
    } finally {
      this.creating.delete(teammateId);
    }
  }

  /** An automation's run: a job of its own, on what the teammate is set to as it starts. */
  async startRoutine(cmd: SessionCreateCommand, teammateId: string): Promise<void> {
    const teammate = this.store.byId(teammateId);
    const task = { title: cmd.title, prompt: cmd.goal, folder: cmd.cwd };
    const settings = teammate && (await this.settings(teammate, task));
    if (!settings || !this.store.byId(teammateId)) throw new Error('Its teammate was removed.');
    const { id, name, look } = teammate;
    await this.host.startChat({ ...cmd, ...settings, teammate: { id, name, look } });
  }

  turnEnded(summary: SessionSummary, reply: string, failure: string | undefined): void {
    if (!teammateOf(summary) || failure || !reply.trim()) return;
    this.host.emit({
      type: 'teammates.reply',
      appSessionId: summary.appSessionId,
      text: reply,
    });
  }

  private settings(
    teammate: Teammate,
    task: Parameters<typeof teammateSettings>[2],
    provider: ProviderKind = DEFAULT_PROVIDER,
  ) {
    return teammateSettings(
      teammate,
      { autonomy: teammate.autonomy, folder: '', harness: { provider } },
      task,
      this.host,
      this.host.limits(),
    );
  }

  private async choose(id: string): Promise<void> {
    const teammate = this.store.byId(id);
    if (!teammate) return;
    // With nothing to run on, the page says Auto and its first message gets the reason.
    const chosen = await this.settings(teammate, { title: teammate.name, prompt: '' }).catch(
      () => undefined,
    );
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

  /** Its chats with the user that still show, oldest first. */
  private conversation(teammateId: string): SessionSummary[] {
    const visible = this.host
      .listChats()
      .filter((chat) => !isHidden(this.host.organization(chat.appSessionId)));
    return ownChats(visible, teammateId);
  }

  /** The first message of a new chat with what was said in the ones above it, which its harness never saw. */
  private async handedOver(goal: string, earlier: readonly SessionSummary[]) {
    // A command would no longer run as one.
    if (earlier.length === 0 || isSlashCommand(goal)) return undefined;
    const pages = await Promise.all(
      earlier.map(({ appSessionId }) =>
        this.host
          .transcriptPage(appSessionId, { limit: BRANCH_CONTEXT_EVENTS, fullText: true })
          .then(
            ({ events }) => events,
            // One that cannot be read must not keep the teammate from going on.
            () => [],
          ),
      ),
    );
    const said = pages.flat().filter(({ role, kind }) => role === 'primary' && kind === 'text');
    return said.length > 0 ? formatBranchPrompt(goal, branchConversation(said)) : undefined;
  }

  private sendMemory(id: string, requestId?: string): void {
    const entries = this.host.memory()?.teammateEntries(id) ?? [];
    this.host.emit({
      type: 'teammates.memory',
      id,
      lines: entries.map(({ id: lineId, text, scope, workspaceLabel }) => ({
        id: lineId,
        text,
        ...(scope === 'workspace' && workspaceLabel ? { where: workspaceLabel } : {}),
      })),
      ...(requestId ? { requestId } : {}),
    });
  }

  private editMemory(id: string, lineId: string, text: string | undefined): void {
    const memory = this.host.memory();
    if (!memory?.teammateEntries(id).some((entry) => entry.id === lineId))
      throw new Error('It no longer remembers this.');
    if (text === undefined) memory.delete(lineId);
    else memory.update({ id: lineId, text });
    const chat = this.conversation(id).at(-1);
    if (chat) this.restartBeforeNextTurn(chat.appSessionId);
  }

  /** So its next turn is told what changed. */
  private restartBeforeNextTurn(appSessionId: string): void {
    const live = this.host.liveChat(appSessionId);
    if (live) live.restartBeforeNextTurn = true;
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

  /** For the agent of a chat the user writes in, so no job, and no turn that a pull request started. */
  async saveFor(appSessionId: string, input: TeammateSaveInput) {
    const chat = this.host.chat(appSessionId);
    const isJob = chat?.startedBy ?? (chat?.teammate && !chat.teammate.own);
    if (!chat || isJob || this.host.isAutoFixTurn(appSessionId))
      throw new Error(
        'Only a chat the user writes in can change teammates. Say in your answer what should change.',
      );
    return this.saveAsked(input);
  }

  /** Makes or changes one on the user's word. Its name alone changes nothing. */
  async saveAsked({ teammate, answers_to: answersTo, ...input }: TeammateSaveInput) {
    if (teammate === undefined && input.name === undefined)
      throw new Error('name is required for a new teammate.');
    const id = teammate === undefined ? undefined : this.store.named(teammate).id;
    const ai = await this.aiFor(input, id);
    // Read after the wait, so what the user changed meanwhile stays.
    const current = id === undefined ? newTeammate() : this.store.byId(id);
    if (!current) throw new Error('That teammate was removed.');
    const {
      name = current.name,
      about = current.about,
      instructions = current.instructions,
    } = input;
    const wanted = {
      ...current,
      name,
      about,
      instructions,
      ai: ai ?? current.ai,
      answersTo: answersTo ?? current.answersTo,
    };
    const saved = !isDeepStrictEqual(wanted, current);
    if (saved) await this.save(wanted);
    return {
      ok: true,
      ...(saved && { saved: id === undefined ? 'new' : 'changed' }),
      teammateId: wanted.id,
      name,
      about,
      instructions,
      ai: wanted.ai,
      answers_to: wanted.answersTo,
      ...(saved && {
        next: 'The user sees it. Say in a sentence what it does now, without ids or setting names.',
      }),
    };
  }

  /** What it is to run on, with what was left out as it is now. Undefined when nothing was named. */
  private async aiFor(
    { harness, profile, model, effort }: TeammateSaveInput,
    id: string | undefined,
  ): Promise<Teammate['ai'] | undefined> {
    if (model === 'auto') return { use: 'auto' };
    if (!harness && !profile && !model && !effort) return undefined;
    const now = id === undefined ? undefined : this.store.byId(id)?.ai;
    const own = now?.use === 'picked' && {
      provider: now.harness,
      droidProfile: now.droidProfile,
      modelId: now.model,
      reasoningEffort: now.effort,
    };
    const chosen = await chatSettings(
      { autonomy: 'high', folder: '', ...(own && { harness: own }) },
      { title: '', prompt: '', harness, profile, model, effort },
      this.host,
    );
    return {
      use: 'picked',
      harness: chosen.provider,
      droidProfile: chosen.droidProfile,
      model: chosen.modelId,
      effort: chosen.reasoningEffort,
    };
  }

  private async save(wanted: Teammate, requestId?: string): Promise<void> {
    const { previous, saved } = await this.store.save(wanted);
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

    const chat = this.conversation(id).at(-1);
    if (!chat || !continuesIn(saved, chat)) return;
    const { appSessionId } = chat;
    if (previous.instructions !== instructions) this.restartBeforeNextTurn(appSessionId);
    if (previous.autonomy !== autonomy) await this.host.setAutonomy(appSessionId, autonomy);
    if (ai.use === 'picked' && !isDeepStrictEqual(previous.ai, ai))
      await this.host.updateModel(appSessionId, {
        modelId: ai.model ?? null,
        reasoningEffort: ai.effort ?? null,
      });
  }
}
