import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import {
  continuesIn,
  newTeammate,
  teammateId,
  ownChats,
  renamedHello,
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
import { branchConversation } from '../branchConversation.js';
import { formatBranchPrompt } from '../branchPrompt.js';
import { errMsg } from '../errors.js';
import type { LibraryMemory } from '../library/LibraryMemory.js';
import type { ChatLaunch } from '../projects/sessions.js';
import { isSlashCommand } from '../providers/catalog.js';
import type { HarnessLimits } from '../providers/harnessLimits.js';
import { DEFAULT_PROVIDER } from '../providers/providerKind.js';
import type { ProviderModelSettings } from '../providers/session.js';
import { isHidden } from '../sidebar/chatOrganization.js';
import { isReportEvent, transcriptEnding } from '../sidebar/transcriptEnding.js';
import {
  cappedNote,
  chatSettings,
  teammateEffort,
  teammateSettings,
  type ChatCatalogs,
} from '../sidebar/chatSettings.js';
import { PRESETS } from './presets.js';
import type { TeammateSaveInput } from './teammateTools.js';
import type { TeammateStore } from './TeammateStore.js';

const REPLY_TAIL_EVENTS = 200;
const HANDED_OVER_EVENTS = 2_000;

type Memory = Pick<
  LibraryMemory,
  'teammateEntries' | 'teammateLines' | 'removeTeammate' | 'remember' | 'update' | 'delete'
>;
type ErrorPayload = Omit<Extract<ServerEvent, { type: 'error' }>, 'type'>;

export interface PreparedProposal {
  proposed: Teammate;
  note?: string;
}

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
  /** Opens a chat that waits for its first message. Throws when it could not. */
  openIdle(chat: Omit<ChatLaunch, 'prompt'>, appSessionId: string): Promise<void>;
  liveChat(appSessionId: string): Pick<LiveSession, 'restartBeforeNextTurn'> | undefined;
  memory(): Memory | undefined;
  setAutonomy(appSessionId: string, autonomy: Autonomy): Promise<void>;
  updateModel(appSessionId: string, settings: ProviderModelSettings): Promise<boolean>;
  patchChat(appSessionId: string, patch: SessionSummaryPatch): void;
  deleteChat(appSessionId: string): Promise<void>;
  removeAutomations(teammateId: string): Promise<void>;
  teammateRemoved(teammateId: string): Promise<void>;
  emit(event: ServerEvent): void;
  emitError(error: ErrorPayload): void;
}

/** The newest turn's answer that says something, for a live turn whose new prompt has none yet. */
function lastAnswer(events: readonly TranscriptEvent[]): string | undefined {
  let end = events.length;
  while (end > 0) {
    const { reply } = transcriptEnding(events.slice(0, end));
    if (reply.trim()) return reply;
    end = events.findLastIndex(
      (event, index) =>
        index < end &&
        event.role === 'primary' &&
        event.author === 'user' &&
        !event.steered &&
        !isReportEvent(event),
    );
  }
  return undefined;
}

/** A teammate with what an agent asked for in place of what it was. */
const drawnUp = (
  current: Teammate,
  {
    name = current.name,
    about = current.about,
    instructions = current.instructions,
    hello,
    starters,
    onPullRequest,
  }: TeammateSaveInput,
  ai = current.ai,
): Teammate => {
  const { onPullRequest: prev, hello: prevHello, starters: prevStarters, ...rest } = current;
  const runsOnPr = onPullRequest ?? prev === true;
  const nextHello = hello ?? (prevHello && renamedHello(prevHello, current.name, name));
  const nextStarters = starters ?? prevStarters;
  return {
    ...rest,
    name,
    about,
    instructions,
    ai,
    ...(nextHello !== undefined && { hello: nextHello }),
    ...(nextStarters?.length ? { starters: nextStarters } : {}),
    ...(runsOnPr && { onPullRequest: true }),
  };
};

const ownChatOf = ({ id, name, look }: Teammate): SessionSummary['teammate'] => ({
  id,
  name,
  look,
  own: true,
});

/** Owns the Teammates page commands, own-conversation creation, and live sync. */
export class TeammateChats {
  /** Settles once a conversation being opened is there, by teammate id. */
  private readonly creating = new Map<string, Promise<unknown>>();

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
        await this.choose(cmd.teammate);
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
        await this.remove(cmd.id, cmd.requestId);
    }
  }

  async remove(id: string, requestId?: string): Promise<void> {
    await this.store.remove(id);
    this.host.memory()?.removeTeammate(id);
    await this.host.removeAutomations(id);
    await this.host.teammateRemoved(id);
    this.sendItems(requestId);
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
    await this.opening(teammateId, () => this.open(cmd, teammateId));
  }

  private opening<T>(teammateId: string, open: () => Promise<T>): Promise<T> {
    const opened = open().finally(() => this.creating.delete(teammateId));
    this.creating.set(teammateId, opened);
    return opened;
  }

  private async open(cmd: SessionCreateCommand, teammateId: string): Promise<void> {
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
        teammate: ownChatOf(teammate),
      });
    } catch (error) {
      this.failCreate(cmd.clientRef, errMsg(error));
    }
  }

  /**
   * The one conversation a message from elsewhere goes to, opened as its page
   * would when there is none to go on in. `prompt` comes back with what was said
   * before when a new chat has to be told.
   */
  async reach(teammateId: string, prompt: string): Promise<{ chat: string; prompt: string }> {
    await this.host.whenChatsKnown();
    for (;;) {
      const opening = this.creating.get(teammateId);
      if (opening) {
        await opening.catch(() => undefined);
        continue;
      }
      const teammate = this.named(teammateId);
      const conversation = this.conversation(teammateId);
      const last = conversation.at(-1);
      // One at work goes on where it is, whatever it was set to run on meanwhile.
      if (last && (last.streaming || continuesIn(teammate, last)))
        return { chat: last.appSessionId, prompt };
      const chat = randomUUID();
      const first = await this.opening(teammateId, async () => {
        const settings = await this.settings(teammate, { title: teammate.name, prompt });
        const handedOver = await this.handedOver(prompt, conversation);
        this.named(teammateId);
        await this.host.openIdle({ ...settings, teammate: ownChatOf(teammate) }, chat);
        return handedOver ?? prompt;
      });
      if (!this.store.byId(teammateId)) await this.host.deleteChat(chat);
      this.named(teammateId);
      return { chat, prompt: first };
    }
  }

  private named(id: string): Teammate {
    const teammate = this.store.byId(id);
    if (!teammate) throw new Error('That teammate was removed.');
    return teammate;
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

  private async choose(teammate: Teammate): Promise<void> {
    // With nothing to run on, the page says Auto and its first message gets the reason.
    const chosen = await this.settings(teammate, { title: teammate.name, prompt: '' }).catch(
      () => undefined,
    );
    if (!chosen) return;
    const { provider, droidProfile, modelId, reasoningEffort } = chosen;
    this.host.emit({
      type: 'teammates.choice',
      id: teammate.id,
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
      presets: [...PRESETS],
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
        this.host.transcriptPage(appSessionId, { limit: HANDED_OVER_EVENTS, fullText: true }).then(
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
    const lines = (this.host.memory()?.teammateEntries(id) ?? []).map(
      ({ id: lineId, text, updatedAt, scope, workspaceLabel }) => ({
        id: lineId,
        text,
        at: updatedAt,
        ...(scope === 'workspace' && workspaceLabel ? { where: workspaceLabel } : {}),
      }),
    );
    this.host.emit({ type: 'teammates.memory', id, lines, ...(requestId ? { requestId } : {}) });
  }

  private editMemory(id: string, lineId: string | undefined, text: string | undefined): void {
    const memory = this.host.memory();
    if (lineId === undefined) {
      if (!memory || !this.store.byId(id))
        throw new Error('This teammate is no longer on your team.');
      if (text === undefined) throw new Error('Memory text cannot be empty.');
      memory.remember({
        scope: 'preference',
        kind: 'rule',
        text,
        sourceKind: 'user',
        teammateId: id,
      });
    } else {
      if (!memory?.teammateEntries(id).some((entry) => entry.id === lineId))
        throw new Error('It no longer remembers this.');
      if (text === undefined) memory.delete(lineId);
      else memory.update({ id: lineId, text });
    }
    const chat = this.conversation(id).at(-1);
    if (chat) this.restartBeforeNextTurn(chat.appSessionId);
  }

  /** So its next turn is told what changed. */
  private restartBeforeNextTurn(appSessionId: string): void {
    const live = this.host.liveChat(appSessionId);
    if (live) live.restartBeforeNextTurn = true;
  }

  private async readReply(appSessionId: string): Promise<void> {
    const chat = this.host.chat(appSessionId);
    if (!chat || !teammateOf(chat)) return;
    const { events } = await this.host.transcriptPage(chat.appSessionId, {
      limit: REPLY_TAIL_EVENTS,
      fullText: true,
    });
    const current = this.host.chat(appSessionId);
    if (!current || !teammateOf(current)) return;
    const latest = transcriptEnding(events).reply;
    const text = current.streaming ? (lastAnswer(events) ?? '') : latest.trim() ? latest : '';
    // Empty says it was read and holds no answer, as a chat stopped early does.
    this.host.emit({ type: 'teammates.reply', appSessionId, text });
  }

  /** For any chat's agent, except a turn Auto-fix woke (whose input comes from strangers on GitHub). */
  async saveFor(appSessionId: string, input: TeammateSaveInput) {
    if (!this.host.chat(appSessionId)) throw new Error('Session is no longer available.');
    if (this.host.isAutoFixTurn(appSessionId))
      throw new Error(
        'A turn started by Auto-fix cannot change teammates. Say in your answer what should change.',
      );
    return this.saveAsked(input);
  }

  /** Changes one, adds a new one at once with add: true, or proposes one on a card. Its name alone changes nothing. */
  async saveAsked({ teammate, start, add, ...input }: TeammateSaveInput) {
    if (teammate === undefined) return this.propose(input, start, add === true);
    if (add !== undefined) throw new Error('add is for a new teammate; leave teammate out.');
    const before = this.store.named(teammate);
    const { id } = before;
    const note = cappedNote(before, input.effort);
    const ai = await this.aiFor(input, before.ai);
    // Read after the wait, so what the user changed meanwhile stays.
    const current = this.named(id);
    const wanted = drawnUp(current, input, ai);
    const saved = !isDeepStrictEqual(wanted, current);
    if (saved) await this.save(wanted);
    const { name, about, instructions, hello, starters } = wanted;
    return {
      ok: true,
      ...(saved && { saved: 'changed' }),
      teammateId: id,
      name,
      about,
      instructions,
      ...(hello !== undefined && { hello }),
      ...(starters !== undefined && { starters }),
      ai: wanted.ai,
      onPullRequest: wanted.onPullRequest === true,
      ...(note ? { note } : {}),
      ...(saved && {
        next: 'The user sees it. Say in a sentence what it does now, without ids or setting names.',
      }),
    };
  }

  /** Builds and validates a proposed teammate (new or updating an open proposal). */
  async prepareProposal(
    input: Omit<TeammateSaveInput, 'teammate' | 'start' | 'add'>,
    existing?: Teammate,
  ): Promise<PreparedProposal> {
    let base: Teammate;
    if (existing) {
      base = existing;
    } else {
      if (input.name === undefined) throw new Error('name is required for a new teammate.');
      const key = input.name.toLowerCase();
      const suggested = PRESETS.find(
        ({ id, name }) => name.toLowerCase() === key && !this.store.byId(id),
      );
      base = suggested ?? {
        ...newTeammate(this.store.list()),
        id: teammateId(input.name),
        name: input.name,
      };
    }
    const note = cappedNote(base, input.effort);
    const name = existing ? (input.name ?? existing.name) : base.name;
    const proposed = this.store.checked(
      drawnUp(base, { ...input, name }, await this.aiFor(input, base.ai)),
    );
    if (!proposed.instructions.trim())
      throw new Error('instructions is required: say how it works.');
    return { proposed, ...(note ? { note } : {}) };
  }

  /** One DROIDEX comes with is offered as it is, but for what the agent says of it. */
  private async propose(
    input: Omit<TeammateSaveInput, 'teammate' | 'start' | 'add'>,
    start: string | undefined,
    add: boolean,
  ) {
    const { habits, questions } = input;
    const { proposed, note } = await this.prepareProposal(input);
    if (add) await this.save(proposed);
    return {
      ok: true,
      ...(add ? { saved: 'added', teammateId: proposed.id } : {}),
      proposed,
      ...(habits && habits.length > 0 ? { habits } : {}),
      ...(questions && questions.length > 0 ? { questions } : {}),
      ...(start ? { start } : {}),
      ...(note ? { note } : {}),
      next: add
        ? `${proposed.name} is on the team now and the user sees its card here. You can use it right away, or tell the user in a line.`
        : `Nothing is saved yet. The user sees ${proposed.name} on a card here and adds it with one click. Say in a sentence why it would help, then go on without it.`,
    };
  }

  /** What it is to run on, with what was left out as it is now. Undefined when nothing was named. */
  private async aiFor(
    { harness, profile, model, effort }: TeammateSaveInput,
    now: Teammate['ai'],
  ): Promise<Teammate['ai'] | undefined> {
    if (model === 'auto') return { use: 'auto' };
    if (!harness && !profile && !model && !effort) return undefined;
    const own = now.use === 'picked' && {
      provider: now.harness,
      droidProfile: now.droidProfile,
      modelId: now.model,
      reasoningEffort: now.effort,
    };
    const chosen = await chatSettings(
      { autonomy: 'high', folder: '', nearestEffort: true, ...(own && { harness: own }) },
      {
        title: '',
        prompt: '',
        harness,
        profile,
        model,
        effort: teammateEffort(now, effort),
      },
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

  async save(wanted: Teammate, requestId?: string): Promise<void> {
    const { previous, saved } = await this.store.save(wanted);
    this.sendItems(requestId);
    if (!previous) return;
    const { id, name, about, look, instructions, autonomy, ai } = saved;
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
    const direct = (level: Autonomy) => level === 'high' || level === 'bypass';
    if (
      previous.name !== name ||
      previous.about !== about ||
      previous.instructions !== instructions ||
      previous.hello !== saved.hello ||
      direct(previous.autonomy) !== direct(autonomy)
    )
      this.restartBeforeNextTurn(appSessionId);
    if (previous.autonomy !== autonomy) await this.host.setAutonomy(appSessionId, autonomy);
    if (ai.use === 'picked' && !isDeepStrictEqual(previous.ai, ai))
      await this.host.updateModel(appSessionId, {
        modelId: ai.model ?? null,
        reasoningEffort: ai.effort ?? null,
      });
  }
}
