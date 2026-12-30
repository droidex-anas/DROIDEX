import { useEffect, useSyncExternalStore } from 'react';
import type {
  ServerEvent,
  SkillInfo,
  Teammate,
  TeammateMemoryLine,
  TeammatesCommand,
} from '@droidex/protocol';
import { useStoreSelector } from '../../hooks/useStore';
import { teammateTag } from '../../lib/appTools';
import { bridge } from '../../lib/bridge';
import { createSession, newClientRef } from '../../lib/commands';
import { pushToast } from '../../lib/toast';

type Choice = Extract<ServerEvent, { type: 'teammates.choice' }>;

interface TeammatesSnapshot {
  teammates: readonly Teammate[];
  /** False until the first list arrives. */
  loaded: boolean;
  /** The last answer of each chat the sidecar told of, by appSessionId. */
  replies: Readonly<Partial<Record<string, string>>>;
  /** What each teammate whose settings were opened remembers, by its id. */
  memories: Readonly<Partial<Record<string, readonly TeammateMemoryLine[]>>>;
  /** What each teammate on Auto would run on, by its id. */
  choices: Readonly<Partial<Record<string, Choice>>>;
  /** The clientRef of the message that last opened each teammate's conversation, by teammate id. */
  starts: Readonly<Partial<Record<string, string>>>;
}

const RESTARTED = 'DROIDEX restarted before this was done. Try again.';

let snapshot: TeammatesSnapshot = {
  teammates: [],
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
export function watchTeammateTags(listener: (tags: SkillInfo[]) => void): () => void {
  initialize();
  let told: readonly Teammate[] | undefined;
  const tell = () => {
    if (told === snapshot.teammates) return;
    told = snapshot.teammates;
    listener(told.map(teammateTag));
  };
  tell();
  return subscribe(tell);
}

/** The teammate the page shows: the one opened last, or the first. */
export function useShownTeammate(): Teammate | undefined {
  const teammates = useTeammates((all) => all.teammates);
  const id = useStoreSelector((state) => state.activeTeammateId);
  return teammates.find((teammate) => teammate.id === id) ?? teammates.at(0);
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

/** Rewords a line a teammate remembers, or without a text removes it. */
export function editMemory(id: string, lineId: string, text?: string): Promise<boolean> {
  return orToast(
    change({ type: 'teammates.editMemory', requestId: newClientRef(), id, lineId, text }),
  );
}

/** What a teammate remembers, read again whenever memory changes. Undefined until it is known. */
export function useMemory(id: string): readonly TeammateMemoryLine[] | undefined {
  useEffect(() => {
    const read = () => bridge.send({ type: 'teammates.readMemory', id });
    read();
    return bridge.subscribe((event) => {
      if (event.type === 'library.changed') read();
    });
  }, [id]);
  return useTeammates(({ memories }) => memories[id]);
}

/** Saves a change made outside its settings. */
export async function changeTeammate(teammate: Teammate): Promise<void> {
  await orToast(saveTeammate(teammate));
}

/** For a change with no form to show a refusal in. Says whether it was made. */
async function orToast(work: Promise<void>): Promise<boolean> {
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

/** What a teammate on Auto would run on, asked for each time its page has no chat to tell it. */
export function useChoice({ id, ai }: Teammate, hasChat: boolean): Choice | undefined {
  const asks = ai.use === 'auto' && !hasChat;
  useEffect(() => {
    if (asks) bridge.send({ type: 'teammates.choose', id });
  }, [asks, id]);
  return useTeammates(({ choices }) => (asks ? choices[id] : undefined));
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
      publish({ teammates: event.teammates, loaded: true });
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
