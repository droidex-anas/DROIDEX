import { useEffect, useMemo, useSyncExternalStore } from 'react';
import type {
  ServerEvent,
  SessionSummary,
  Teammate,
  TeammateMemoryLine,
  TeammatesCommand,
} from '@droidex/protocol';
import { loadBotAvatar } from '../../components/bots/LazyBotAvatar';
import { useStoreSelector } from '../../hooks/useStore';
import { teammateTag } from '../../lib/appTools';
import { bridge } from '../../lib/bridge';
import { createSession, newClientRef } from '../../lib/commands';
import { pushToast } from '../../lib/toast';
import type { TeammateTags } from './useTeammateTags';

type Choice = Extract<ServerEvent, { type: 'teammates.choice' }>;

interface TeammatesSnapshot {
  teammates: readonly Teammate[];
  /** All ready-made teammates DROIDEX comes with. Saving one adds it; Reset goes back to it. */
  presets: readonly Teammate[];
  /** False until the first list arrives. */
  loaded: boolean;
  /** The last answer of each chat the sidecar told of, by appSessionId. */
  replies: Readonly<Partial<Record<string, string>>>;
  /** What each teammate remembers, by its id. */
  memories: Readonly<Partial<Record<string, readonly TeammateMemoryLine[]>>>;
  /** What each teammate on Auto, saved or only offered, would run on, by its id. */
  choices: Readonly<Partial<Record<string, Choice>>>;
  /** The clientRef of the message that last opened each teammate's conversation, by teammate id. */
  starts: Readonly<Partial<Record<string, string>>>;
}

let fromBot = false;

/** The bot's chat opens the page, so Back leads there. */
export function comeFromBot(): void {
  fromBot = true;
}

/** Whether the bot's chat opened the page, until that visit has begun. */
export function isFromBot(): boolean {
  return fromBot;
}

export function forgetBot(): void {
  fromBot = false;
}

const RESTARTED = 'DROIDEX restarted before this was done. Try again.';

let snapshot: TeammatesSnapshot = {
  teammates: [],
  presets: [],
  loaded: false,
  replies: {},
  memories: {},
  choices: {},
  starts: {},
};
let initialized = false;
const listeners = new Set<() => void>();
const asked = new Set<string>();
/** What gives back a first message whose chat has not opened yet, by clientRef. */
const unopened = new Map<string, (reason: string) => void>();
const changes = new Map<string, { resolve: () => void; reject: (error: Error) => void }>();

/** `select` returns a part as it is held, so a change elsewhere draws nothing again. */
export function useTeammates<T>(select: (snapshot: TeammatesSnapshot) => T): T {
  initialize();
  return useSyncExternalStore(subscribe, () => select(snapshot));
}

/** Tells `listener` the tags of the teammates now and after each change, until the answer is called. */
export function watchTeammateTags(listener: (tags: TeammateTags) => void): () => void {
  initialize();
  let told: readonly Teammate[] | undefined;
  const tell = () => {
    if (told === snapshot.teammates) return;
    told = snapshot.teammates;
    listener({ tags: told.map(teammateTag), offers: offeredOf(snapshot).map(teammateTag) });
  };
  tell();
  return subscribe(tell);
}

/** Adds the ready-made teammate of that name, unless it is on the team. */
export function joinTeam(name: string): void {
  const teammate = offeredOf(snapshot).find((one) => one.name === name);
  if (teammate) void changeTeammate(teammate);
}

/** The ready-made teammates not yet on the user's team. */
export function useOfferedTeammates(): readonly Teammate[] {
  const teammates = useTeammates((all) => all.teammates);
  const presets = useTeammates((all) => all.presets);
  return useMemo(() => offeredOf({ teammates, presets }), [teammates, presets]);
}

/** One whose name the user gave to a teammate of their own is not offered. */
function offeredOf({
  teammates,
  presets,
}: Pick<TeammatesSnapshot, 'teammates' | 'presets'>): readonly Teammate[] {
  const taken = new Set(teammates.flatMap(({ id, name }) => [id, name.toLowerCase()]));
  return presets.filter(({ id, name }) => !taken.has(id) && !taken.has(name.toLowerCase()));
}

/** The teammate the page shows: the one opened last, or the first. Nobody beside the work of one that is gone. */
export function useShownTeammate(): Teammate | undefined {
  const teammates = useTeammates((all) => all.teammates);
  const id = useStoreSelector((state) => state.activeTeammateId);
  const work = useShownWork();
  return teammates.find((teammate) => teammate.id === id) ?? (work ? undefined : teammates.at(0));
}

/** The piece of work the page shows in place of a conversation, if one. */
export function useShownWork(): SessionSummary | undefined {
  return useStoreSelector(({ activeTeammateWorkId: id, sessions }) =>
    id && Object.hasOwn(sessions, id) ? sessions[id] : undefined,
  );
}

/** The last answer in a chat, asked for once. */
export function useReply(appSessionId: string | undefined): string | undefined {
  useEffect(() => {
    if (!appSessionId || asked.has(appSessionId)) return;
    asked.add(appSessionId);
    bridge.send({ type: 'teammates.readReply', appSessionId });
  }, [appSessionId]);
  return useTeammates(({ replies }) => (appSessionId ? replies[appSessionId] : undefined));
}

/** Saves a new or changed teammate. Rejects with the reason when it is refused. */
export function saveTeammate(teammate: Teammate): Promise<void> {
  return change({ type: 'teammates.save', requestId: newClientRef(), teammate });
}

/** Adds a note without `lineId`, rewords one with `lineId` and `text`, or removes one with `lineId` alone. */
export function editMemory(
  id: string,
  lineId: string | undefined,
  text?: string,
): Promise<boolean> {
  return orToast(
    change({ type: 'teammates.editMemory', requestId: newClientRef(), id, lineId, text }),
  );
}

/** Asks now, and again of a sidecar that replaces the one asked. */
function ask(send: () => void): () => void {
  send();
  return bridge.subscribeRuntimeReplaced(send);
}

/** What a teammate remembers, read again whenever memory changes. Undefined until it is known. */
export function useMemory(id: string): readonly TeammateMemoryLine[] | undefined {
  useEffect(() => {
    const read = () => bridge.send({ type: 'teammates.readMemory', id });
    const stopAsking = ask(read);
    const stopWatching = bridge.subscribe((event) => {
      if (event.type === 'library.changed') read();
    });
    return () => {
      stopAsking();
      stopWatching();
    };
  }, [id]);
  return useTeammates(({ memories }) => memories[id]);
}

/** Saves one from outside its settings, where a toast says why it was refused. Says whether it was saved. */
export function changeTeammate(teammate: Teammate): Promise<boolean> {
  return orToast(saveTeammate(teammate));
}

/** For a change with no form to show a refusal in. Says whether it was made. */
export async function orToast(work: Promise<void>): Promise<boolean> {
  try {
    await work;
    return true;
  } catch (failure) {
    pushToast(failure instanceof Error ? failure.message : String(failure), 'error');
    return false;
  }
}

export function removeTeammate(id: string): Promise<void> {
  return change({ type: 'teammates.remove', requestId: newClientRef(), id });
}

export function resetTeammate(id: string): Promise<void> {
  return change({ type: 'teammates.reset', requestId: newClientRef(), id });
}

/** What a teammate on Auto would run on, asked for whenever there is no chat to tell it. */
export function useChoice(teammate: Teammate, hasChat = false): Choice | undefined {
  const asks = teammate.ai.use === 'auto' && !hasChat;
  useEffect(() => {
    if (!asks) return;
    return ask(() => bridge.send({ type: 'teammates.choose', teammate }));
  }, [asks, teammate]);
  return useTeammates(({ choices }) => (asks ? choices[teammate.id] : undefined));
}

/** Opens a teammate's conversation with its first message. `onFailed` gives the message back. */
export function startConversation(
  { id, name }: Teammate,
  command: Parameters<typeof createSession>[0],
  onFailed: (reason: string) => void,
): void {
  unopened.set(command.clientRef, onFailed);
  publish({ starts: { ...snapshot.starts, [id]: command.clientRef } });
  try {
    createSession({ ...command, teammateId: id, title: name });
  } catch (failure) {
    const reason = failure instanceof Error ? failure.message : String(failure);
    pushToast(reason, 'error');
    failStart(command.clientRef, reason);
  }
}

function change(command: Extract<TeammatesCommand, { requestId: string }>): Promise<void> {
  initialize();
  return new Promise((resolve, reject) => {
    changes.set(command.requestId, { resolve, reject });
    if (bridge.sendIfConnected(command)) return;
    changes.delete(command.requestId);
    reject(new Error('Reconnect to DROIDEX to change this.'));
  });
}

function initialize(): void {
  if (initialized) return;
  initialized = true;
  bridge.subscribe(handleEvent);
  // A replaced sidecar never answers what the old one was still working on.
  bridge.subscribeRuntimeReplaced(() => {
    for (const appSessionId of asked)
      if (snapshot.replies[appSessionId] === undefined)
        bridge.send({ type: 'teammates.readReply', appSessionId });
    for (const { reject } of changes.values()) reject(new Error(RESTARTED));
    changes.clear();
    if (unopened.size > 0) pushToast(RESTARTED, 'error');
    for (const clientRef of unopened.keys()) failStart(clientRef, RESTARTED);
  });
  bridge.send({ type: 'teammates.list' });
}

function handleEvent(event: ServerEvent): void {
  switch (event.type) {
    case 'teammates.items':
      publish({ teammates: event.teammates, presets: event.presets, loaded: true });
      // Ahead of the first place that shows a face. Failing that, it loads there.
      if (event.teammates.length > 0) loadBotAvatar().catch(() => undefined);
      settle(event.requestId);
      return;
    case 'teammates.memory':
      publish({ memories: { ...snapshot.memories, [event.id]: event.lines } });
      settle(event.requestId);
      return;
    case 'teammates.reply':
      // A read that found nothing can land after the answer that came meanwhile.
      if (event.text || snapshot.replies[event.appSessionId] === undefined)
        publish({ replies: { ...snapshot.replies, [event.appSessionId]: event.text } });
      return;
    case 'teammates.choice':
      publish({ choices: { ...snapshot.choices, [event.id]: event } });
      return;
    case 'session.created':
      if (event.clientRef) unopened.delete(event.clientRef);
      return;
    case 'connection':
      if (event.status === 'connected') bridge.send({ type: 'teammates.list' });
      return;
    case 'error':
      if (event.requestId) {
        changes.get(event.requestId)?.reject(new Error(event.message));
        changes.delete(event.requestId);
      }
      if (event.clientRef) failStart(event.clientRef, event.message);
      return;
    default:
      return;
  }
}

function settle(requestId: string | undefined): void {
  if (!requestId) return;
  changes.get(requestId)?.resolve();
  changes.delete(requestId);
}

function failStart(clientRef: string, reason: string): void {
  unopened.get(clientRef)?.(reason);
  unopened.delete(clientRef);
}

function publish(next: Partial<TeammatesSnapshot>): void {
  snapshot = { ...snapshot, ...next };
  listeners.forEach((listener) => {
    listener();
  });
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
